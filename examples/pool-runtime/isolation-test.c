// Run once without the filter to establish the positive control, then under it.
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

int main(int argc, char **argv) {
    int control = argc == 2 && strcmp(argv[1], "control") == 0;
    int domains[] = { AF_INET, AF_INET6 };
    int types[] = { SOCK_STREAM, SOCK_DGRAM };
    for (int i = 0; i < 2; i++) {
        for (int j = 0; j < 2; j++) {
            int fd = socket(domains[i], types[j], 0);
            if (control ? fd < 0 : (fd >= 0 || errno != EPERM)) return 1;
            if (fd >= 0) close(fd);
        }
    }
    if (!control && (syscall(SYS_io_uring_setup, 0, NULL) != -1 || errno != EPERM)) return 2;
    int pair[2];
    char data[4];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) ||
        write(pair[0], "ping", 4) != 4 || read(pair[1], data, 4) != 4 ||
        memcmp(data, "ping", 4)) return 3;
    puts(control ? "IP sockets available" : "IP sockets blocked, Unix stream works");
    return 0;
}
