#include "bh_tar_bz2.h"

#include <bzlib.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#define BH_BLOCK_SIZE 512
#define BH_IO_BUF_SIZE 65536
#define BH_MAX_NAME_LEN 4096

static int64_t parse_octal(const char *buf, size_t len) {
  int64_t val = 0;
  size_t i = 0;
  while (i < len && (buf[i] == ' ' || buf[i] == '\0')) {
    i++;
  }
  for (; i < len && buf[i] != '\0' && buf[i] != ' '; i++) {
    if (buf[i] < '0' || buf[i] > '7') {
      return -1;
    }
    if (val > (INT64_MAX >> 3)) {
      return -1;
    }
    val = (val << 3) | (buf[i] - '0');
  }
  return val;
}

static int parse_gnu_size(const char *buf, size_t len, int64_t *out) {
  if (len > 0 && ((unsigned char)buf[0] & 0x80) != 0) {
    /* GNU base-256 positive integer encoding. */
    uint64_t val = (unsigned char)(buf[0] & 0x7f);
    if ((val & 0x40) != 0) {
      return -1; /* negative sizes not supported */
    }
    for (size_t i = 1; i < len; i++) {
      if (val > (uint64_t)(INT64_MAX >> 8)) {
        return -1;
      }
      val = (val << 8) | (unsigned char)buf[i];
    }
    *out = (int64_t)val;
    return 0;
  }
  int64_t v = parse_octal(buf, len);
  if (v < 0) {
    return -1;
  }
  *out = v;
  return 0;
}

static int is_zero_block(const unsigned char *block) {
  for (size_t i = 0; i < BH_BLOCK_SIZE; i++) {
    if (block[i] != 0) {
      return 0;
    }
  }
  return 1;
}

static int is_safe_relative_path(const char *path) {
  if (path == NULL || path[0] == '\0' || path[0] == '/') {
    return 0;
  }
  const char *p = path;
  while (*p != '\0') {
    if (*p == '\\') {
      return 0;
    }
    if (*p == '.' && p[1] == '.' && (p[2] == '/' || p[2] == '\0')) {
      return 0;
    }
    const char *slash = strchr(p, '/');
    if (slash == NULL) {
      break;
    }
    p = slash + 1;
  }
  return 1;
}

static int mkdir_p(const char *dir_path) {
  char tmp[BH_MAX_NAME_LEN];
  size_t len = strlen(dir_path);
  if (len == 0 || len >= sizeof(tmp)) {
    return -1;
  }
  memcpy(tmp, dir_path, len + 1);
  if (len > 1 && tmp[len - 1] == '/') {
    tmp[len - 1] = '\0';
  }
  for (char *p = tmp + 1; *p != '\0'; p++) {
    if (*p == '/') {
      *p = '\0';
      if (mkdir(tmp, 0755) != 0 && errno != EEXIST) {
        return -1;
      }
      *p = '/';
    }
  }
  if (mkdir(tmp, 0755) != 0 && errno != EEXIST) {
    return -1;
  }
  return 0;
}

static int ensure_parent_dirs(const char *file_path) {
  char tmp[BH_MAX_NAME_LEN];
  size_t len = strlen(file_path);
  if (len == 0 || len >= sizeof(tmp)) {
    return -1;
  }
  memcpy(tmp, file_path, len + 1);
  char *slash = strrchr(tmp, '/');
  if (slash == NULL || slash == tmp) {
    return 0;
  }
  *slash = '\0';
  return mkdir_p(tmp);
}

static int bz_read_exact(BZFILE *bz, unsigned char *buf, size_t count) {
  size_t got = 0;
  while (got < count) {
    int bzerr = BZ_OK;
    int chunk = (count - got) > (size_t)INT_MAX ? INT_MAX : (int)(count - got);
    int n = BZ2_bzRead(&bzerr, bz, buf + got, chunk);
    if (bzerr != BZ_OK && bzerr != BZ_STREAM_END) {
      return -1;
    }
    if (n <= 0) {
      return got == 0 && bzerr == BZ_STREAM_END ? 0 : -1;
    }
    got += (size_t)n;
    if (bzerr == BZ_STREAM_END && got < count) {
      return -1;
    }
  }
  return 1;
}

static int bz_skip_bytes(BZFILE *bz, int64_t count, unsigned char *scratch, size_t scratch_len) {
  int64_t remaining = count;
  while (remaining > 0) {
    size_t step = remaining > (int64_t)scratch_len ? scratch_len : (size_t)remaining;
    int rc = bz_read_exact(bz, scratch, step);
    if (rc <= 0) {
      return -1;
    }
    remaining -= (int64_t)step;
  }
  return 0;
}

static int parse_pax_path(const char *data, size_t len, char *out_path, size_t out_cap) {
  size_t pos = 0;
  while (pos < len) {
    /* Each PAX record: "<length> <key>=<value>\n" */
    size_t rec_start = pos;
    int64_t rec_len = 0;
    while (pos < len && data[pos] >= '0' && data[pos] <= '9') {
      if (rec_len > (INT64_MAX / 10)) {
        return -1;
      }
      rec_len = rec_len * 10 + (data[pos] - '0');
      pos++;
    }
    if (pos >= len || data[pos] != ' ' || rec_len <= (int64_t)(pos - rec_start + 1)) {
      return -1;
    }
    size_t rec_end = rec_start + (size_t)rec_len;
    if (rec_end > len) {
      return -1;
    }
    pos++; /* skip space */
    size_t kv_len = rec_end - pos;
    if (kv_len > 5 && strncmp(data + pos, "path=", 5) == 0) {
      size_t val_len = kv_len - 5;
      if (val_len > 0 && data[pos + 5 + val_len - 1] == '\n') {
        val_len--;
      }
      if (val_len >= out_cap) {
        return -1;
      }
      memcpy(out_path, data + pos + 5, val_len);
      out_path[val_len] = '\0';
    }
    pos = rec_end;
  }
  return 0;
}

static int read_meta_payload(
    BZFILE *bz,
    int64_t size,
    char **out_buf,
    size_t *out_len,
    unsigned char *scratch,
    size_t scratch_len) {
  if (size < 0 || size > 1024 * 1024) {
    return -1;
  }
  size_t alloc_len = (size_t)size;
  char *buf = (char *)malloc(alloc_len + 1);
  if (buf == NULL) {
    return -1;
  }
  if (alloc_len > 0) {
    if (bz_read_exact(bz, (unsigned char *)buf, alloc_len) <= 0) {
      free(buf);
      return -1;
    }
  }
  buf[alloc_len] = '\0';
  int64_t pad = (BH_BLOCK_SIZE - (size % BH_BLOCK_SIZE)) % BH_BLOCK_SIZE;
  if (pad > 0 && bz_skip_bytes(bz, pad, scratch, scratch_len) != 0) {
    free(buf);
    return -1;
  }
  *out_buf = buf;
  *out_len = alloc_len;
  return 0;
}

int32_t bh_extract_tar_bz2_prefix(
    const char *archive_path,
    const char *expected_prefix,
    const char *dest_dir,
    int64_t max_total_bytes,
    bh_tar_progress_cb progress_cb,
    void *ctx) {
  if (archive_path == NULL || expected_prefix == NULL || dest_dir == NULL || max_total_bytes <= 0) {
    return -1;
  }

  FILE *fp = fopen(archive_path, "rb");
  if (fp == NULL) {
    return -1;
  }

  int bzerr = BZ_OK;
  BZFILE *bz = BZ2_bzReadOpen(&bzerr, fp, 0, 0, NULL, 0);
  if (bz == NULL || bzerr != BZ_OK) {
    fclose(fp);
    return -1;
  }

  unsigned char *io_buf = (unsigned char *)malloc(BH_IO_BUF_SIZE);
  if (io_buf == NULL) {
    BZ2_bzReadClose(&bzerr, bz);
    fclose(fp);
    return -1;
  }

  int32_t rc = 0;
  int64_t total_written = 0;
  size_t prefix_len = strlen(expected_prefix);
  char gnu_long_name[BH_MAX_NAME_LEN];
  char pax_path[BH_MAX_NAME_LEN];
  gnu_long_name[0] = '\0';
  pax_path[0] = '\0';
  unsigned char header[BH_BLOCK_SIZE];

  while (1) {
    int hrc = bz_read_exact(bz, header, BH_BLOCK_SIZE);
    if (hrc == 0) {
      break;
    }
    if (hrc < 0) {
      rc = -1;
      break;
    }
    if (is_zero_block(header)) {
      break;
    }

    int64_t entry_size = 0;
    if (parse_gnu_size((const char *)(header + 124), 12, &entry_size) != 0 || entry_size < 0) {
      rc = -1;
      break;
    }

    char typeflag = (char)header[156];
    int64_t pad = (BH_BLOCK_SIZE - (entry_size % BH_BLOCK_SIZE)) % BH_BLOCK_SIZE;

    if (typeflag == 'L') {
      char *meta = NULL;
      size_t meta_len = 0;
      if (read_meta_payload(bz, entry_size, &meta, &meta_len, io_buf, BH_IO_BUF_SIZE) != 0) {
        rc = -1;
        break;
      }
      if (meta_len >= sizeof(gnu_long_name)) {
        free(meta);
        rc = -4;
        break;
      }
      memcpy(gnu_long_name, meta, meta_len);
      gnu_long_name[meta_len] = '\0';
      free(meta);
      continue;
    }

    if (typeflag == 'x') {
      char *meta = NULL;
      size_t meta_len = 0;
      if (read_meta_payload(bz, entry_size, &meta, &meta_len, io_buf, BH_IO_BUF_SIZE) != 0) {
        rc = -1;
        break;
      }
      if (parse_pax_path(meta, meta_len, pax_path, sizeof(pax_path)) != 0) {
        free(meta);
        rc = -1;
        break;
      }
      free(meta);
      continue;
    }

    if (typeflag == 'g' || typeflag == 'K') {
      gnu_long_name[0] = '\0';
      pax_path[0] = '\0';
      if (bz_skip_bytes(bz, entry_size + pad, io_buf, BH_IO_BUF_SIZE) != 0) {
        rc = -1;
        break;
      }
      continue;
    }

    char raw_name[BH_MAX_NAME_LEN];
    if (pax_path[0] != '\0') {
      strncpy(raw_name, pax_path, sizeof(raw_name) - 1);
      raw_name[sizeof(raw_name) - 1] = '\0';
    } else if (gnu_long_name[0] != '\0') {
      strncpy(raw_name, gnu_long_name, sizeof(raw_name) - 1);
      raw_name[sizeof(raw_name) - 1] = '\0';
    } else {
      char name_part[101];
      char prefix_part[156];
      memcpy(name_part, header, 100);
      name_part[100] = '\0';
      memcpy(prefix_part, header + 345, 155);
      prefix_part[155] = '\0';
      if (prefix_part[0] != '\0') {
        snprintf(raw_name, sizeof(raw_name), "%s/%s", prefix_part, name_part);
      } else {
        snprintf(raw_name, sizeof(raw_name), "%s", name_part);
      }
    }
    gnu_long_name[0] = '\0';
    pax_path[0] = '\0';

    /* Reject symlinks and hardlinks anywhere in the archive. */
    if (typeflag == '1' || typeflag == '2') {
      rc = -4;
      break;
    }

    /* Strip optional leading "./" from tar entries. */
    const char *norm_name = raw_name;
    if (norm_name[0] == '.' && norm_name[1] == '/') {
      norm_name += 2;
    }

    /* Only extract regular files matching expected_prefix. */
    if ((typeflag != '0' && typeflag != '\0') ||
        (prefix_len > 0 && strncmp(norm_name, expected_prefix, prefix_len) != 0)) {
      if (bz_skip_bytes(bz, entry_size + pad, io_buf, BH_IO_BUF_SIZE) != 0) {
        rc = -1;
        break;
      }
      continue;
    }

    const char *rel = norm_name + prefix_len;
    if (rel[0] == '\0') {
      if (bz_skip_bytes(bz, entry_size + pad, io_buf, BH_IO_BUF_SIZE) != 0) {
        rc = -1;
        break;
      }
      continue;
    }

    if (!is_safe_relative_path(rel)) {
      rc = -4;
      break;
    }

    if (entry_size > max_total_bytes - total_written) {
      rc = -3;
      break;
    }

    char out_path[BH_MAX_NAME_LEN];
    int written_len = snprintf(out_path, sizeof(out_path), "%s/%s", dest_dir, rel);
    if (written_len <= 0 || (size_t)written_len >= sizeof(out_path)) {
      rc = -4;
      break;
    }

    if (ensure_parent_dirs(out_path) != 0) {
      rc = -1;
      break;
    }

    FILE *out_fp = fopen(out_path, "wb");
    if (out_fp == NULL) {
      rc = -1;
      break;
    }

    int64_t remaining = entry_size;
    while (remaining > 0) {
      size_t step = remaining > BH_IO_BUF_SIZE ? BH_IO_BUF_SIZE : (size_t)remaining;
      int rrc = bz_read_exact(bz, io_buf, step);
      if (rrc <= 0) {
        rc = -1;
        break;
      }
      if (fwrite(io_buf, 1, step, out_fp) != step) {
        rc = -1;
        break;
      }
      remaining -= (int64_t)step;
      total_written += (int64_t)step;
      if (progress_cb != NULL && progress_cb(total_written, ctx) == 0) {
        rc = -2;
        break;
      }
    }

    if (fclose(out_fp) != 0 && rc == 0) {
      rc = -1;
    }
    if (rc != 0) {
      break;
    }

    if (pad > 0 && bz_skip_bytes(bz, pad, io_buf, BH_IO_BUF_SIZE) != 0) {
      rc = -1;
      break;
    }
  }

  free(io_buf);
  BZ2_bzReadClose(&bzerr, bz);
  fclose(fp);
  return rc;
}
