//go:build windows

package main

import (
	"path/filepath"
	"syscall"
	"unsafe"
)

var (
	kernel32            = syscall.NewLazyDLL("kernel32.dll")
	getDiskFreeSpaceExW = kernel32.NewProc("GetDiskFreeSpaceExW")
)

// diskFree returns the bytes available to the calling user on the volume
// backing path, via the Win32 GetDiskFreeSpaceExW API (no external deps).
func diskFree(path string) (int64, bool) {
	// GetDiskFreeSpaceExW accepts a directory; use the path's volume root
	// fallback to the path itself if it has no parent.
	dir := filepath.VolumeName(path)
	if dir == "" {
		dir = path
	} else {
		dir += `\`
	}
	p, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return 0, false
	}
	var freeForUser uint64
	r, _, _ := getDiskFreeSpaceExW.Call(
		uintptr(unsafe.Pointer(p)),
		uintptr(unsafe.Pointer(&freeForUser)),
		0, // lpTotalNumberOfBytes (unused)
		0, // lpTotalNumberOfFreeBytes (unused)
	)
	if r == 0 {
		return 0, false
	}
	return int64(freeForUser), true
}
