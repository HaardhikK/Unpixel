// Remembers the window the learner was in and gives it focus back after the typing box closes.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { log } from './log.mjs';

// Electron can take focus but cannot hand it back to another app: blur() and setFocusable(false) activate
// whatever window is next in z-order. A small resident PowerShell remembers the foreground window and
// restores it. Windows lets only the process that sent the last input change the foreground window, so
// the helper taps an unassigned virtual key (0xE8) right before.
// Each command carries a number that its reply repeats, so a late reply never reaches the wrong caller.
const TIMEOUT_MS = 300;
const SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -Name W -Namespace U -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
'@
$saved = [IntPtr]::Zero
[Console]::Out.WriteLine('ready')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $id, $cmd = $line.Split(' ', 2)
  if ($cmd -eq 'save') { $saved = [U.W]::GetForegroundWindow(); $out = 'saved' }
  elseif ($cmd -eq 'restore') {
    [U.W]::keybd_event(0xE8, 0, 0, [UIntPtr]::Zero)
    [U.W]::keybd_event(0xE8, 0, 2, [UIntPtr]::Zero)
    $out = [U.W]::SetForegroundWindow($saved)
  }
  elseif ($cmd -eq 'title') {
    $sb = New-Object System.Text.StringBuilder 512
    [void][U.W]::GetWindowText([U.W]::GetForegroundWindow(), $sb, 512)
    $out = $sb.ToString() -replace '[\r\n]', ' '
  }
  else { $out = 'unknown' }
  [Console]::Out.WriteLine("$id $out")
}
`;

const powershell = () =>
  path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export function createFocusKeeper() {
  const child = spawn(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let ready = false;
  let seq = 0;
  const waiting = new Map();
  let buffer = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === 'ready') {
        ready = true;
        continue;
      }
      const space = line.indexOf(' ');
      waiting.get(line.slice(0, space))?.(line.slice(space + 1));
    }
  });
  child.on('exit', () => {
    ready = false;
    for (const wake of [...waiting.values()]) wake('');
  });
  child.on('error', (err) => log('focus keeper unavailable:', err.message));
  child.stdin.on('error', () => {});

  const command = (name) =>
    new Promise((resolve) => {
      if (!ready) return resolve('');
      const id = String(++seq);
      const timer = setTimeout(() => done(''), TIMEOUT_MS);
      const done = (answer) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(answer);
      };
      waiting.set(id, done);
      child.stdin.write(`${id} ${name}\n`);
    });

  return {
    save: () => command('save'),
    restore: async () => (await command('restore')) === 'True',
    // The title of the window in front, as the learner sees it (empty if the helper is not ready).
    title: () => command('title'),
    dispose: () => child.kill(),
  };
}
