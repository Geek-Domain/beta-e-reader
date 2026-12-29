#ifndef BH_TAR_BZ2_H
#define BH_TAR_BZ2_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Returns 1 to continue, 0 to cancel extraction. */
typedef int32_t (*bh_tar_progress_cb)(int64_t bytes_written, void *ctx);

/*
 * Stream-extract regular files matching `expected_prefix` from a `.tar.bz2`
 * archive into `dest_dir`.
 *
 * Returns:
 *   0  success
 *  -1  invalid archive or I/O error
 *  -2  cancelled by progress_cb
 *  -3  max_total_bytes exceeded
 *  -4  unsafe entry path, symlink, or hardlink rejected
 */
int32_t bh_extract_tar_bz2_prefix(
    const char *archive_path,
    const char *expected_prefix,
    const char *dest_dir,
    int64_t max_total_bytes,
    bh_tar_progress_cb progress_cb,
    void *ctx);

#ifdef __cplusplus
}
#endif

#endif /* BH_TAR_BZ2_H */
