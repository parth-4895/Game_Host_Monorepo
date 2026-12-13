// Portable test defaults; shell-style VAR=value does not run in Windows cmd.exe.
process.env.LOG_LEVEL ??= "silent";
