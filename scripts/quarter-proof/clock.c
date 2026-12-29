#define _GNU_SOURCE
#include <time.h>
#include <sys/time.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
/* Each Vitest worker process starts QUARTER_IN seconds before a quarter ends. Its children keep its clock. */
static long long v;
__attribute__((constructor)) static void init(void) {
  char b[4096] = {0}; int f = open("/proc/self/cmdline", O_RDONLY); long n = f >= 0 ? read(f, b, 4095) : 0; if (f >= 0) close(f);
  for (long i = 0; i < n; i++) if (!b[i]) b[i] = ' ';
  const char *in = getenv("QUARTER_IN"), *s = getenv("SHIFT_NS");
  if (in && strstr(b, "workers/forks")) {
    struct timespec t; syscall(SYS_clock_gettime, CLOCK_REALTIME, &t);
    long long now = t.tv_sec * 1000000000LL + t.tv_nsec, q = 900000000000LL;
    v = (now / q + 2) * q - (long long)(atof(in) * 1e9) - now;
    char o[32]; snprintf(o, 32, "%lld", v); setenv("SHIFT_NS", o, 1);
    if (getenv("QUARTER_LOG")) { int l = open(getenv("QUARTER_LOG"), O_WRONLY|O_CREAT|O_APPEND, 0600); if (l >= 0) { dprintf(l, "%d\n", getpid()); close(l);} }
  } else if (s) v = atoll(s);
}
int clock_gettime(clockid_t id, struct timespec *t) {
  int r = syscall(SYS_clock_gettime, id, t);
  if (!r && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) {
    long long n = t->tv_sec * 1000000000LL + t->tv_nsec + v; t->tv_sec = n / 1000000000LL; t->tv_nsec = n % 1000000000LL; }
  return r;
}
int gettimeofday(struct timeval *restrict t, void *restrict z) { struct timespec s; int r = clock_gettime(CLOCK_REALTIME, &s); t->tv_sec = s.tv_sec; t->tv_usec = s.tv_nsec / 1000; return r; }
time_t time(time_t *o) { struct timespec s; clock_gettime(CLOCK_REALTIME, &s); if (o) *o = s.tv_sec; return s.tv_sec; }
