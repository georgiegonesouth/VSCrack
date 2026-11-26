/* Force-included (-include) when compiling node-pty's pty.node for the release
 * binary, so the addon runs on any x86-64 glibc >= 2.17 rather than only on
 * glibc as new as the build machine's.
 *
 * - cfset[io]speed got new symbol versions in glibc 2.42 and pthread_sigmask
 *   in 2.32; pin the original GLIBC_2.2.5 versions, which every glibc exports.
 * - openpty/forkpty/login_tty moved from libutil to libc in 2.34 (new
 *   versions); pty-compat.c provides private implementations instead, so no
 *   reference to them is emitted at all.
 */
#ifndef VSCRACK_GLIBC_COMPAT_H
#define VSCRACK_GLIBC_COMPAT_H
#if defined(__linux__) && defined(__x86_64__)
__asm__(".symver cfsetospeed,cfsetospeed@GLIBC_2.2.5");
__asm__(".symver cfsetispeed,cfsetispeed@GLIBC_2.2.5");
__asm__(".symver pthread_sigmask,pthread_sigmask@GLIBC_2.2.5");
#endif
#endif
