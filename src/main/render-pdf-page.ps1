param([Parameter(Mandatory)][string]$PdfFile, [Parameter(Mandatory)][int]$Page)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$operation = $methods | Where-Object { $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$action = $methods | Where-Object { !$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Wait-Result($request, $type) {
  $task = $operation.MakeGenericMethod($type).Invoke($null, @($request))
  $task.Wait()
  $task.Result
}
$inputFile = [System.IO.File]::OpenRead($PdfFile)
$inputStream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($inputFile)
$doc = Wait-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($inputStream)) ([Windows.Data.Pdf.PdfDocument])
if ($Page -lt 1 -or $Page -gt $doc.PageCount) { throw 'Page outside document' }
$item = $doc.GetPage($Page - 1)
$memory = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
try {
  $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $opts.DestinationWidth = [uint32][Math]::Max(1,[Math]::Round(1600 * $item.Size.Width / [Math]::Max($item.Size.Width,$item.Size.Height)))
  $task = $action.Invoke($null, @($item.RenderToStreamAsync($memory,$opts)))
  $task.Wait()
  $memory.Seek(0)
  $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($memory)
  try { $stream.CopyTo([Console]::OpenStandardOutput()) } finally { $stream.Dispose() }
} finally { $memory.Dispose(); $item.Dispose(); $inputStream.Dispose(); $inputFile.Dispose() }
