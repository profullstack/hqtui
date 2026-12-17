#ifndef TAVI_MACHINE_H
#define TAVI_MACHINE_H
struct tavi_snapshot {
    double cpuPercent, memoryUsed, memoryTotal, diskUsed, diskTotal;
    double cores, loadAverage, uptime, downloadRate, uploadRate;
};
extern struct tavi_snapshot machine;
#endif
