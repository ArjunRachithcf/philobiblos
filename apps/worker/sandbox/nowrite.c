/*
 * nowrite: the media worker's child runs under it (gate round 2). It sets no_new_privs, installs a seccomp filter that
 * refuses every way of changing a file, then executes Node with the child's arguments. The filter is inherited by
 * everything the child starts (ffmpeg, ffprobe) and cannot be removed. No capability is needed: an unprivileged process
 * may install a filter once no_new_privs is set (the container already sets it: no-new-privileges).
 *
 * Refused with EPERM: opening a file for writing (O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND; O_TMPFILE carries one
 * of them), creat, renames, unlinks, rmdir, mkdir, links, symlinks, mknod, chmod and chown of any kind, truncate,
 * utime(s), extended attributes, bind (a Unix socket's file), io_uring (it would bypass the filter), ptrace,
 * process_vm_writev and pidfd_getfd (writing into, or taking descriptors from, the worker's main process, which has the
 * same user). openat2 is refused with ENOSYS (its flags are behind a pointer the filter cannot read; libc falls back to
 * openat). Writing to descriptors the child already holds (its stderr pipe, the IPC socket) still works: those are not
 * files in the job folder. A syscall of another ABI (x32, a foreign arch) kills the process.
 *
 * Usage: nowrite <node arguments...>; the Node binary is PHILOBIBLOS_SANDBOX_NODE (removed from the environment before
 * Node starts). Built from this file alone (apps/worker/sandbox/build.sh): no library beyond libc.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#else
#error "nowrite: x86_64 and aarch64 only"
#endif

#define WRITE_FLAGS (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)
#define NR offsetof(struct seccomp_data, nr)
#define ARG_LO(i) offsetof(struct seccomp_data, args[i])
#define DENY_NR(n) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 1), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
/* An open-like call: refused when its flags (argument i) carry a write flag; the number is reloaded after. */
#define DENY_OPEN(n, i) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 4), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, ARG_LO(i)), \
  BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, WRITE_FLAGS, 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)

int main(int argc, char **argv) {
  const char *node = getenv("PHILOBIBLOS_SANDBOX_NODE");
  if (argc < 2 || !node || node[0] != '/') { fputs("nowrite: PHILOBIBLOS_SANDBOX_NODE (absolute) and Node's arguments\n", stderr); return 126; }
  struct sock_filter f[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, NR),
#if defined(__x86_64__)
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), /* x32 */
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    DENY_NR(__NR_creat), DENY_NR(__NR_rename), DENY_NR(__NR_unlink), DENY_NR(__NR_rmdir), DENY_NR(__NR_mkdir),
    DENY_NR(__NR_link), DENY_NR(__NR_symlink), DENY_NR(__NR_mknod), DENY_NR(__NR_chmod), DENY_NR(__NR_chown),
    DENY_NR(__NR_lchown), DENY_NR(__NR_utime), DENY_NR(__NR_utimes), DENY_NR(__NR_futimesat),
#endif
    DENY_NR(__NR_renameat), DENY_NR(__NR_renameat2), DENY_NR(__NR_unlinkat), DENY_NR(__NR_mkdirat),
    DENY_NR(__NR_linkat), DENY_NR(__NR_symlinkat), DENY_NR(__NR_mknodat), DENY_NR(__NR_fchmod), DENY_NR(__NR_fchmodat),
    DENY_NR(452 /* fchmodat2 */), DENY_NR(__NR_fchown), DENY_NR(__NR_fchownat), DENY_NR(__NR_truncate),
    DENY_NR(__NR_utimensat), DENY_NR(__NR_setxattr), DENY_NR(__NR_lsetxattr), DENY_NR(__NR_fsetxattr),
    DENY_NR(__NR_removexattr), DENY_NR(__NR_lremovexattr), DENY_NR(__NR_fremovexattr), DENY_NR(__NR_bind),
    DENY_NR(__NR_io_uring_setup), DENY_NR(__NR_io_uring_enter), DENY_NR(__NR_io_uring_register), DENY_NR(__NR_ptrace),
    DENY_NR(__NR_process_vm_writev), DENY_NR(438 /* pidfd_getfd */),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 437 /* openat2 */, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
#if defined(__x86_64__)
    DENY_OPEN(__NR_open, 1),
#endif
    DENY_OPEN(__NR_openat, 2),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW), /* anything else */
  };
  struct sock_fprog prog = { .len = (unsigned short)(sizeof f / sizeof f[0]), .filter = f };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) { perror("nowrite: no_new_privs"); return 126; }
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog) != 0) { perror("nowrite: seccomp"); return 126; }
  char *path = strdup(node);
  unsetenv("PHILOBIBLOS_SANDBOX_NODE");
  argv[0] = path;
  execv(path, argv);
  perror("nowrite: exec");
  return 126;
}
