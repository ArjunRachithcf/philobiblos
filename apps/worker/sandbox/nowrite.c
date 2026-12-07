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
 * same user), the kernel keyring (keyctl, add_key, request_key), and, since round 3, setxattrat, removexattrat and
 * file_setattr. openat2 is refused with ENOSYS (its flags are behind a pointer the filter cannot read; libc falls back
 * to openat), and so is every syscall numbered above the highest this filter knows (NR_KNOWN_MAX): a later kernel's new
 * call is refused, never let through. socket() is refused for every family but AF_UNIX (round 3: the child connected
 * to the worker's own Node inspector on 127.0.0.1), and SIGUSR1 can be sent to no one (kill, tkill, tgkill,
 * rt_sigqueueinfo, rt_tgsigqueueinfo, pidfd_send_signal): it would open a Node process's inspector. Round 4: nor
 * can the kernel be made to send one for the child (a descriptor's owner by fcntl F_SETOWN, F_SETOWN_EX, F_SETSIG or
 * ioctl FIOSETOWN, SIOCSPGRP; clone with CLONE_PARENT, whose exit signal would go to the worker; clone3, whose flags
 * the filter cannot read, answers ENOSYS), and nothing is kept between one child and the next outside a file (SysV
 * shared memory, message queues and semaphores, POSIX message queues, memfd_secret). This filter is a second layer for
 * SIGUSR1: what holds is every Node of the image running with --disable-sigusr1 (the worker main refuses to start
 * without it). Round 5: SIGSTOP, SIGTSTP, SIGTTIN and SIGTTOU are refused as SIGUSR1 is (a stopped worker would hold
 * every later job; the worker also runs as its container's first process, which no stop signal reaches from inside),
 * and prctl PR_SET_NAME and PR_SET_MM (a process's name, its memory map's fields: read by the next child in /proc).
 * Other signals stay possible (the filter cannot tell the child's own processes from the worker's, which
 * has the same user): at worst the worker dies and Docker restarts it. Writing to descriptors the child already holds (its stderr pipe, its answer
 * pipe) still works: those are not files in the job folder. A syscall of another ABI (x32, a foreign arch) kills the
 * process.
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
#include <sys/socket.h>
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
/* The highest syscall number this filter was written against (Linux 6.17: file_setattr); above it, ENOSYS. */
#define NR_KNOWN_MAX 469
#define NR offsetof(struct seccomp_data, nr)
#define ARG_LO(i) offsetof(struct seccomp_data, args[i])
#define DENY_NR(n) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 1), BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
/* A call refused when argument i (its low 32 bits) is `v`; the number is reloaded after. */
#define DENY_ARG_EQ(n, i, v) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 4), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, ARG_LO(i)), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v), 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, NR)
/* A call refused unless argument i (its low 32 bits) is `v`; the number is reloaded after. */
#define DENY_ARG_NE(n, i, v) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 4), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, ARG_LO(i)), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (v), 1, 0), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, NR)
/* A signal call refused when its signal (argument i) is SIGUSR1, SIGSTOP, SIGTSTP, SIGTTIN or SIGTTOU (round 5: a
 * stopped worker main would hold every later job); the number is reloaded after. */
#define DENY_SIGS(n, i) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 8), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, ARG_LO(i)), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 10 /* SIGUSR1 */, 4, 0), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 19 /* SIGSTOP */, 3, 0), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 20 /* SIGTSTP */, 2, 0), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 21 /* SIGTTIN */, 1, 0), \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 22 /* SIGTTOU */, 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, NR)
/* A call refused when argument i (its low 32 bits) has any bit of `mask`; the number is reloaded after. */
#define DENY_ARG_SET(n, i, mask) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 4), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, ARG_LO(i)), \
  BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, (mask), 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM), \
  BPF_STMT(BPF_LD | BPF_W | BPF_ABS, NR)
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
    DENY_NR(__NR_keyctl), DENY_NR(__NR_add_key), DENY_NR(__NR_request_key),
    DENY_NR(463 /* setxattrat */), DENY_NR(466 /* removexattrat */), DENY_NR(469 /* file_setattr */),
    /* Round 4: nothing kept between one child and the next outside a file (SysV IPC, POSIX message queues). */
    DENY_NR(__NR_shmget), DENY_NR(__NR_shmat), DENY_NR(__NR_shmctl), DENY_NR(__NR_msgget), DENY_NR(__NR_msgsnd),
    DENY_NR(__NR_msgrcv), DENY_NR(__NR_msgctl), DENY_NR(__NR_semget), DENY_NR(__NR_semop), DENY_NR(__NR_semtimedop),
    DENY_NR(__NR_semctl), DENY_NR(__NR_mq_open), DENY_NR(__NR_mq_unlink), DENY_NR(__NR_mq_timedsend),
    DENY_NR(__NR_mq_timedreceive), DENY_NR(__NR_mq_notify), DENY_NR(__NR_mq_getsetattr), DENY_NR(447 /* memfd_secret */),
    /* clone3's flags are behind a pointer: ENOSYS, and libc falls back to clone, whose flags the filter reads. */
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 435 /* clone3 */, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
    BPF_JUMP(BPF_JMP | BPF_JGT | BPF_K, NR_KNOWN_MAX, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
    DENY_ARG_NE(__NR_socket, 0, AF_UNIX), DENY_ARG_NE(__NR_socketpair, 0, AF_UNIX),
    DENY_SIGS(__NR_kill, 1), DENY_SIGS(__NR_tkill, 1), DENY_SIGS(__NR_tgkill, 2),
    DENY_SIGS(__NR_rt_sigqueueinfo, 1), DENY_SIGS(__NR_rt_tgsigqueueinfo, 2), DENY_SIGS(424 /* pidfd_send_signal */, 1),
    /* Round 5: no process renamed, and no memory map rewritten, as a place to leave something for the next child. */
    DENY_ARG_EQ(__NR_prctl, 0, 15 /* PR_SET_NAME */), DENY_ARG_EQ(__NR_prctl, 0, 35 /* PR_SET_MM */),
    /* Round 4: no signal sent on another's behalf. A descriptor's owner (fcntl F_SETOWN, F_SETOWN_EX, F_SETSIG; ioctl
     * FIOSETOWN, SIOCSPGRP) would have the kernel signal the worker's main process (SIGIO, or SIGUSR1 by F_SETSIG), and
     * clone with CLONE_PARENT makes a process whose exit signal (any, SIGUSR1 too) goes to the child's parent, the worker
     * main. */
    DENY_ARG_EQ(__NR_fcntl, 1, F_SETOWN), DENY_ARG_EQ(__NR_fcntl, 1, F_SETOWN_EX), DENY_ARG_EQ(__NR_fcntl, 1, F_SETSIG),
    DENY_ARG_EQ(__NR_ioctl, 1, 0x8901 /* FIOSETOWN */), DENY_ARG_EQ(__NR_ioctl, 1, 0x8902 /* SIOCSPGRP */),
    DENY_ARG_SET(__NR_clone, 0, 0x00008000 /* CLONE_PARENT */),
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
