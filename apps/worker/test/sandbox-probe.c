/* The worker's tests run this under nowrite: what each syscall answers (its errno, or 0), one per line. */
#define _GNU_SOURCE
#include <errno.h>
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
  return 0;
}
