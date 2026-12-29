// How macOS's memory counters follow 512 MiB that are written to, over time.
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#define SIZE (512UL << 20)
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static struct vm_statistics64 s;
static double mb(double pages) { return pages * getpagesize() / 1048576.0; }
static double used(void) {
  mach_msg_type_number_t n = HOST_VM_INFO64_COUNT; memset(&s, 0, sizeof s);
  if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&s, &n)) { puts("refused"); exit(1); }
  return mb((double)s.internal_page_count - s.purgeable_count + s.wire_count + s.compressor_page_count);
}
static double own(void) {
  task_vm_info_data_t t; mach_msg_type_number_t n = TASK_VM_INFO_COUNT;
  task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&t, &n); return t.phys_footprint / 1048576.0;
}
static void line(const char *what, double t0, double base) {
  double u = used();
  printf("  %-9s +%5.0f ms used %+7.0f | active %6.0f inactive %6.0f internal %6.0f purgeable %5.0f wired %5.0f compressor %5.0f free %5.0f | own %4.0f\n",
    what, (now() - t0) * 1000, u - base, mb(s.active_count), mb(s.inactive_count), mb(s.internal_page_count), mb(s.purgeable_count), mb(s.wire_count), mb(s.compressor_page_count), mb(s.free_count), own());
}
static void round_(int n, int random_, int pause_ms) {
  usleep(pause_ms * 1000);
  double base = used(), t0 = now(); printf("round %d, %s, after a pause of %d ms\n", n, random_ ? "random bytes" : "ones", pause_ms); line("before", t0, base);
  char *p = mmap(0, SIZE, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
  if (random_) arc4random_buf(p, SIZE); else memset(p, 1, SIZE);
  int at[] = {0, 20, 100, 300, 600, 1000, 1500, 2500};
  t0 = now();
  for (int i = 0; i < 8; i++) { double w = at[i] / 1000.0 - (now() - t0); if (w > 0) usleep(w * 1e6); line("taken", t0, base); }
  munmap(p, SIZE); line("given", t0, base);
}
int main(void) {
  setbuf(stdout, 0);
  puts("== 40 readings without a pause: how many differ from the one before");
  double last = 0; int same = 0; double t0 = now(); for (int i = 0; i < 40; i++) { double u = used(); same += u == last; last = u; }
  printf("  %d of 39 the same, in %.1f ms\n", same, (now() - t0) * 1000);
  puts("== tight rounds, one reading before and one after");
  for (int i = 0; i < 12; i++) { double a = used(); char *p = mmap(0, SIZE, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0); memset(p, 1, SIZE); double b = used(); munmap(p, SIZE); printf("  used %+.1f MB at %.0f ms\n", b - a, (now() - t0) * 1000); }
  for (int i = 0; i < 3; i++) round_(i, 0, 1500);
  round_(3, 1, 1500); round_(4, 0, 0); round_(5, 0, 0);
  return 0;
}
