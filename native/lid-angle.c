#include <IOKit/hid/IOHIDManager.h>
#include <stdio.h>
#include <unistd.h>

// Apple SPU lid-angle HID, as seen on Mac16,7. No keyboard events, writes,
// device seizure or wake commands. Unknown models simply have no reading.
static void match(CFMutableDictionaryRef d, CFStringRef key, int value) {
    CFNumberRef n = CFNumberCreate(NULL, kCFNumberIntType, &value);
    CFDictionarySetValue(d, key, n);
    CFRelease(n);
}

int main(void) {
    IOHIDManagerRef manager = IOHIDManagerCreate(NULL, 0);
    if (!manager) return 1;
    CFMutableDictionaryRef d = CFDictionaryCreateMutable(NULL, 0,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    match(d, CFSTR(kIOHIDVendorIDKey), 0x05ac);
    match(d, CFSTR(kIOHIDProductIDKey), 0x8104);
    match(d, CFSTR(kIOHIDDeviceUsagePageKey), 0x20);
    match(d, CFSTR(kIOHIDDeviceUsageKey), 0x8a);
    IOHIDManagerSetDeviceMatching(manager, d);
    CFRelease(d);
    if (IOHIDManagerOpen(manager, 0) != kIOReturnSuccess) return 1;
    CFSetRef devices = IOHIDManagerCopyDevices(manager);
    if (!devices || CFSetGetCount(devices) != 1) return 1;
    const void *device;
    CFSetGetValues(devices, &device);
    do {
        uint8_t bytes[8] = {0};
        CFIndex length = sizeof(bytes);
        IOReturn status = IOHIDDeviceGetReport((IOHIDDeviceRef)device,
            kIOHIDReportTypeFeature, 1, bytes, &length);
        if (status || length < 3 || bytes[0] != 1) return 1;
        unsigned degrees = bytes[1] | (bytes[2] << 8);
        if (degrees > 180) return 1;
        printf("%u\n", degrees);
        if (fflush(stdout)) return 1;
    } while (getppid() != 1 && usleep(500000) == 0);
    CFRelease(devices);
    IOHIDManagerClose(manager, 0);
    CFRelease(manager);
    return 0;
}
