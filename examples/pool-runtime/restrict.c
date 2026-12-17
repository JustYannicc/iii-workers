// Install before starting the proxy or its health check. Fargate shares an
// interface between containers, so the task's firewall cannot enforce this.
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__aarch64__) && __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__
#define NATIVE_ARCH AUDIT_ARCH_AARCH64
#elif defined(__x86_64__) && !defined(__ILP32__)
#define NATIVE_ARCH AUDIT_ARCH_X86_64
#else
#error Unsupported syscall ABI
#endif

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define IS(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define RETURN(value) BPF_STMT(BPF_RET | BPF_K, value)
#define DENY RETURN(SECCOMP_RET_ERRNO | EPERM)
#define BLOCK(name) IS(SYS_##name, 0, 1), DENY

static int restrict_network(void) {
    struct sock_filter rules[] = {
        LOAD(arch),
        IS(NATIVE_ARCH, 1, 0),
        RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        // Reject x32 and unrecognized negative syscall numbers too.
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000U, 0, 1),
        DENY,
        BLOCK(io_uring_setup),
        BLOCK(io_uring_register),
        BLOCK(io_uring_enter),
        BLOCK(pidfd_getfd),
        BLOCK(ptrace),
        BLOCK(process_vm_writev),
        BLOCK(process_vm_readv),
        // No descriptor imports via SCM_RIGHTS. The sidecar uses read/write.
        BLOCK(recvmsg),
        BLOCK(recvmmsg),
        IS(SYS_socket, 1, 0),
        IS(SYS_socketpair, 0, 3),
        LOAD(args[0]),
        IS(AF_UNIX, 1, 0),
        DENY,
        RETURN(SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = {
        .len = sizeof(rules) / sizeof(rules[0]),
        .filter = rules,
    };
    for (int fd = 0; fd <= 2; fd++) {
        struct stat st;
        if (fstat(fd, &st) < 0 || S_ISSOCK(st.st_mode)) return -1;
    }
    if (syscall(SYS_close_range, 3U, ~0U, 0U) != 0) return -1;
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return -1;
    return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program);
}

int main(int argc, char **argv) {
    if (argc < 2 || argv[1][0] != '/' || restrict_network() != 0) {
        fputs("Cannot enforce Unix socket isolation\n", stderr);
        return 125;
    }
    execv(argv[1], argv + 1);
    return 126;
}
