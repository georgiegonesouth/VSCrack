/* Private openpty/forkpty/login_tty for the release build of node-pty's
 * pty.node (see glibc-compat.h). Built only from long-standing POSIX/glibc
 * primitives (posix_openpt, grantpt, unlockpt, ptsname_r, ...), so they add no
 * glibc version requirement. Hidden visibility keeps them inside pty.node.
 */
#define _GNU_SOURCE
#include "glibc-compat.h"
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>

#define HIDDEN __attribute__((visibility("hidden")))

HIDDEN int openpty(int *amaster, int *aslave, char *name,
                   const struct termios *termp, const struct winsize *winp) {
  char buf[512];
  int master = posix_openpt(O_RDWR | O_NOCTTY);
  if (master < 0) return -1;
  if (grantpt(master) < 0 || unlockpt(master) < 0 ||
      ptsname_r(master, buf, sizeof buf) != 0) goto fail;
  int slave = open(buf, O_RDWR | O_NOCTTY);
  if (slave < 0) goto fail;
  if (termp) tcsetattr(slave, TCSAFLUSH, termp);
  if (winp) ioctl(slave, TIOCSWINSZ, winp);
  *amaster = master;
  *aslave = slave;
  if (name) strcpy(name, buf);
  return 0;
fail: {
    int e = errno;
    close(master);
    errno = e;
    return -1;
  }
}

HIDDEN int login_tty(int fd) {
  setsid();
  if (ioctl(fd, TIOCSCTTY, 0) < 0) return -1;
  dup2(fd, 0);
  dup2(fd, 1);
  dup2(fd, 2);
  if (fd > 2) close(fd);
  return 0;
}

HIDDEN pid_t forkpty(int *amaster, char *name, const struct termios *termp,
                     const struct winsize *winp) {
  int master, slave;
  if (openpty(&master, &slave, name, termp, winp) < 0) return -1;
  pid_t pid = fork();
  if (pid < 0) {
    close(master);
    close(slave);
    return -1;
  }
  if (pid == 0) {
    close(master);
    if (login_tty(slave) < 0) _exit(1);
    return 0;
  }
  close(slave);
  *amaster = master;
  return pid;
}
