// getmntinfo from one thread, then from two at once: how many lists lack "/".
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/param.h>
#include <sys/mount.h>
#define N 20000
static void *ask(void *bad) {
  for (int i = 0; i < N; i++) {
    struct statfs *m; int n = getmntinfo(&m, MNT_NOWAIT), root = 0;
    for (int k = 0; k < n; k++) root |= !strcmp(m[k].f_mntonname, "/");
    *(int *)bad += !root;
  }
  return 0;
}
int main(void) {
  setbuf(stdout, 0);
  int a = 0, b = 0, c = 0; ask(&a); printf("one thread: %d of %d lists without /\n", a, N);
  pthread_t t; pthread_create(&t, 0, ask, &b); ask(&c); pthread_join(t, 0);
  printf("two threads: %d of %d lists without /\n", b + c, 2 * N);
  return 0;
}
