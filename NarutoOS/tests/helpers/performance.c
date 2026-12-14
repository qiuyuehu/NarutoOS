// Sample only the PIDs supplied by the isolated fixture. No process enumeration.
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
    mach_timebase_info_data_t time;
    if (mach_timebase_info(&time) != KERN_SUCCESS) return 1;
    for (int i = 1; i < argc; ++i) {
        int pid = atoi(argv[i]);
        struct rusage_info_v4 info = {0};
        if (pid <= 0 || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info)) return 2;
        double seconds = (info.ri_user_time + info.ri_system_time) * (double)time.numer / time.denom / 1e9;
        printf("%d %.9f %llu %llu %llu %llu\n", pid, seconds, info.ri_resident_size,
               info.ri_phys_footprint, info.ri_lifetime_max_phys_footprint, info.ri_diskio_byteswritten);
    }
    return 0;
}
