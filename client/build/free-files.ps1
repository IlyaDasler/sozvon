# Освобождает папку Созвона перед установкой или удалением.
# Сначала отправляем приложению штатный запрос закрытия и ждём освобождения файлов.
# Если оно не закрылось, установщик предложит пользователю закрыть его вручную;
# принудительное завершение может потерять черновик или другое несохранённое состояние.
# Коды выхода: 0 — папка свободна, 3 — файлы держит другая программа (её имя — в файле -Report).
param([string]$Dir, [string]$Exe, [string]$Report, [int]$Seconds = 25)

$ErrorActionPreference = 'Stop'
if (-not $Dir) { exit 2 }
if (-not (Test-Path -LiteralPath $Dir)) { exit 0 }
$dirItem = Get-Item -LiteralPath $Dir
if (-not $dirItem.PSIsContainer -or -not $dirItem.Parent) { exit 2 }
for ($parentDir = $dirItem; $parentDir; $parentDir = $parentDir.Parent) {
  if ($parentDir.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
}
$root = $dirItem.FullName.TrimEnd('\') + '\'

Add-Type -ErrorAction Stop @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Locks {
  [StructLayout(LayoutKind.Sequential)] struct UNIQUE_PROCESS { public int Pid; public System.Runtime.InteropServices.ComTypes.FILETIME Start; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct INFO {
    public UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string AppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public int Status; public int Session; [MarshalAs(UnmanagedType.Bool)] public bool Restartable; }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] files, uint a, IntPtr b, uint c, string[] d);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint need, ref uint n, [In, Out] INFO[] list, ref uint reasons);
  // Кто держит файлы: «pid|имя»
  public static List<string> Who(string[] files) {
    uint h;
    int start = RmStartSession(out h, 0, Guid.NewGuid().ToString());
    if (start != 0) throw new InvalidOperationException("RmStartSession failed: " + start);
    try {
      int register = RmRegisterResources(h, (uint)files.Length, files, 0, IntPtr.Zero, 0, null);
      if (register != 0) throw new InvalidOperationException("RmRegisterResources failed: " + register);
      uint need = 0, n = 0, reasons = 0;
      int rc = RmGetList(h, out need, ref n, null, ref reasons);
      if (rc == 234 && need > 0) {
        var list = new INFO[need]; n = need;
        int listResult = RmGetList(h, out need, ref n, list, ref reasons);
        if (listResult != 0) throw new InvalidOperationException("RmGetList failed: " + listResult);
        var result = new List<string>();
        for (int i = 0; i < n; i++) result.Add(list[i].Process.Pid + "|" + list[i].AppName);
        return result;
      }
      if (rc != 0) throw new InvalidOperationException("RmGetList failed: " + rc);
      return new List<string>();
    } finally { RmEndSession(h); }
  }
}
"@

# Установщик или деинсталлятор, который нас запустил, не трогаем (деинсталлятор может работать прямо из папки)
$parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$self = @($PID, $parent)

function Ours {
  $targetExe = [IO.Path]::GetFullPath((Join-Path $root $Exe))
  $processIds = @(Get-CimInstance Win32_Process | Where-Object {
    # Совпадения имени или общего родительского каталога недостаточно: выбранный путь установки
    # может быть широким. Закрываем только процесс именно этого Sozvon.exe.
    # Если Windows не раскрыла ExecutablePath, безопаснее оставить процесс и показать его lock.
    $self -notcontains $_.ProcessId -and $_.ExecutablePath -and
      [string]::Equals([IO.Path]::GetFullPath($_.ExecutablePath), $targetExe, [StringComparison]::OrdinalIgnoreCase)
  } | Select-Object -ExpandProperty ProcessId)
  foreach ($processId in $processIds) {
    # Win32_Process is used only to match the exact executable path; Get-Process
    # supplies CloseMainWindow/MainWindowHandle for a graceful shutdown request.
    try { Get-Process -Id $processId -ErrorAction Stop } catch {}
  }
}

# Never follow a junction when scanning or let extraction write through one.
function Get-InstallFiles([string]$Path) {
  foreach ($item in Get-ChildItem -LiteralPath $Path -Force) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
    if ($item.PSIsContainer) {
      Get-InstallFiles $item.FullName
    } elseif ($item.Extension -match '^\.(exe|dll|pak|asar|bin|dat|node|json)$') {
      $item.FullName
    }
  }
}
$files = @(Get-InstallFiles $root)
$deadline = (Get-Date).AddSeconds($Seconds)
$closeRequested = @{}
$others = @()

while ($true) {
  $ours = @(Ours)
  foreach ($p in $ours) {
    # WM_CLOSE asks the top-level window to exit cleanly. Never force-terminate
    # Electron renderer/helper processes or elevate to kill the application.
    if ($p.MainWindowHandle -ne 0 -and -not $closeRequested.ContainsKey([int]$p.Id)) {
      try {
        $null = $p.CloseMainWindow()
        $closeRequested[[int]$p.Id] = $true
      } catch {}
    }
  }
  if ($ours.Count) {
    Start-Sleep -Milliseconds 700
    $ours = @(Ours)
  }

  $others = @()
  if ($files.Count) {
    $others = @([Locks]::Who($files) | Where-Object { $self -notcontains [int]($_.Split('|')[0]) })
  }
  if (-not $ours.Count -and -not $others.Count) { exit 0 }
  if ((Get-Date) -gt $deadline) { break }
  Start-Sleep -Seconds 1
}

$names = @($ours | ForEach-Object { $_.ProcessName }) + @($others | ForEach-Object { $_.Split('|', 2)[1] }) | Select-Object -Unique
if ($Report) { ($names -join ', ') | Out-File -LiteralPath $Report -Encoding Unicode -NoNewline }
exit 3
