"""How much memory this process may take, enforced by the system: the child processes that read
untrusted files set it on themselves (`isolated.py`). Linux limits the address space; Windows
limits the memory a job object's processes commit. macOS enforces neither."""

import sys


def limit_memory(limit: int) -> bool:
    """Allocations past `limit` bytes fail from now on. False where that cannot be enforced
    (or with no limit, 0)."""
    if limit <= 0:
        return False
    if sys.platform == "win32":
        return _limit_with_job(limit)
    import resource

    try:
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except ValueError, OSError:
        return False
    return True


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _EXTENDED_LIMIT_INFORMATION = 9
    _LIMIT_PROCESS_MEMORY = 0x100

    class _BasicLimits(ctypes.Structure):
        _fields_ = (
            ("PerProcessUserTimeLimit", wintypes.LARGE_INTEGER),
            ("PerJobUserTimeLimit", wintypes.LARGE_INTEGER),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        )

    class _ExtendedLimits(ctypes.Structure):
        _fields_ = (
            ("BasicLimitInformation", _BasicLimits),
            ("IoInfo", ctypes.c_ulonglong * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        )

    def _limit_with_job(limit: int) -> bool:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateJobObjectW.restype = wintypes.HANDLE
        kernel.CreateJobObjectW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR)
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        kernel.SetInformationJobObject.argtypes = (
            wintypes.HANDLE,
            ctypes.c_int,
            ctypes.c_void_p,
            wintypes.DWORD,
        )
        kernel.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
        # The handle stays open on purpose: the limit lasts as long as the process.
        job = kernel.CreateJobObjectW(None, None)
        if not job:
            return False
        limits = _ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = _LIMIT_PROCESS_MEMORY
        limits.ProcessMemoryLimit = limit
        size = ctypes.sizeof(limits)
        return bool(
            kernel.SetInformationJobObject(
                job, _EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), size
            )
            and kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())
        )


# Windows exit codes from here up are NTSTATUS errors: the process crashed.
_NTSTATUS_ERROR = 0xC0000000


def was_killed(exit_code: int | None) -> bool:
    """Whether a child ended by a signal (or, on Windows, an unhandled fault) rather than by
    itself: the memory limit, or a crash in C code."""
    code = exit_code or 0
    return code < 0 or code >= _NTSTATUS_ERROR
