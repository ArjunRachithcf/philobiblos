/* The worker's tests run this under nowrite: what each syscall answers (its errno, or 0), one per line. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <sys/prctl.h>
#include <sys/ioctl.h>
#include <sys/ipc.h>
#include <sys/wait.h>
#include <signal.h>
#include <stdio.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

static void report(const char *name, long r) { printf("%s %d\n", name, r < 0 ? errno : 0); }

int main(void) {
  report("setxattrat", syscall(463, -100, ".", 0, "user.x", 0, 0));
  report("removexattrat", syscall(466, -100, ".", 0, "user.x"));
  report("file_setattr", syscall(469, -100, ".", 0, 0, 0));
  report("keyctl", syscall(SYS_keyctl, 0, 0, 0, 0, 0));
  report("add_key", syscall(SYS_add_key, "user", "x", "y", 1, -2));
  report("future", syscall(470));
  report("far_future", syscall(999));
  report("inet", socket(AF_INET, SOCK_STREAM, 0));
  report("inet6", socket(AF_INET6, SOCK_DGRAM, 0));
  report("netlink", socket(AF_NETLINK, SOCK_RAW, 0));
  report("unix", socket(AF_UNIX, SOCK_STREAM, 0));
  report("usr1_parent", kill(getppid(), 10));
  report("signal0_parent", kill(getppid(), 0));
  /* Round 4: nothing kept between children, no signal by the kernel on the child's behalf. */
  report("shmget", syscall(SYS_shmget, IPC_PRIVATE, 4096, IPC_CREAT | 0600));
  report("msgget", syscall(SYS_msgget, IPC_PRIVATE, IPC_CREAT | 0600));
  report("semget", syscall(SYS_semget, IPC_PRIVATE, 1, IPC_CREAT | 0600));
  report("mq_open", syscall(SYS_mq_open, "x", O_RDWR | O_CREAT, 0600, 0));
  report("memfd_secret", syscall(447, 0));
  int p[2];
  if (pipe(p) != 0) return 1;
  report("f_setown", fcntl(p[0], F_SETOWN, getppid()));
  report("f_setsig", fcntl(p[0], F_SETSIG, 10));
  struct f_owner_ex o = { F_OWNER_PID, getppid() };
  report("f_setown_ex", fcntl(p[0], F_SETOWN_EX, &o));
  int pid = getppid();
  report("fiosetown", ioctl(p[0], 0x8901, &pid));
  report("f_getfl", fcntl(p[0], F_GETFL));
  long c = syscall(SYS_clone, CLONE_PARENT | 10, 0, 0, 0, 0);
  if (c == 0) _exit(0);
  report("clone_parent", c);
  report("clone3", syscall(435, 0, 0));
  long f = fork();
  if (f == 0) _exit(0);
  if (f > 0) waitpid(f, 0, 0);
  report("fork", f);
  /* Round 5: no stop signal to anyone (refused before it is sent: the parent is never stopped), no renaming. */
  report("stop_parent", kill(getppid(), SIGSTOP));
  report("tstp_parent", kill(getppid(), SIGTSTP));
  report("ttin_self", syscall(SYS_tkill, syscall(SYS_gettid), SIGTTIN));
  report("ttou_self", syscall(SYS_tgkill, getpid(), syscall(SYS_gettid), SIGTTOU));
  report("set_name", prctl(PR_SET_NAME, "stash", 0, 0, 0));
  report("set_mm", prctl(PR_SET_MM, PR_SET_MM_ARG_START, 0, 0, 0));
  char name[17] = { 0 };
  report("get_name", prctl(PR_GET_NAME, name, 0, 0, 0));
  return 0;
}
