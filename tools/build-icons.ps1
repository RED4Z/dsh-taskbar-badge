# Build-time icon renderer for the DSH taskbar badge helper.
# Produces multi-resolution PNG-in-ICO assets for counts 1..99 and 99+ (file 100.ico).
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outRoot = Join-Path $root 'bin\icons'
$sizes = @(16, 20, 24, 32, 40, 48)
$palette = [ordered]@{
  orange = [System.Drawing.Color]::FromArgb(255, 249, 115, 22)
  green  = [System.Drawing.Color]::FromArgb(255, 34, 197, 94)
}

foreach ($entry in $palette.GetEnumerator()) {
  $dir = Join-Path $outRoot $entry.Key
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  for ($n = 1; $n -le 100; $n++) {
    $label = if ($n -eq 100) { '99+' } else { "$n" }
    $frames = New-Object System.Collections.Generic.List[byte[]]
    foreach ($size in $sizes) {
      $bitmap = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)
        $s = [single]$size
        $scale = $s / 32.0
        $fill = New-Object System.Drawing.SolidBrush($entry.Value)
        try { $g.FillEllipse($fill, [single](1.0 * $scale), [single](1.0 * $scale), [single](30.0 * $scale), [single](30.0 * $scale)) } finally { $fill.Dispose() }
        $border = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [single](2.0 * $scale))
        try { $g.DrawEllipse($border, [single](2.2 * $scale), [single](2.2 * $scale), [single](27.6 * $scale), [single](27.6 * $scale)) } finally { $border.Dispose() }

        if ($n -eq 100) { $baseSize = 10.5 } elseif ($n -gt 9) { $baseSize = 15.0 } else { $baseSize = 19.0 }
        $fontSize = [single]([Math]::Max(6.5, $baseSize * $scale))
        $font = New-Object System.Drawing.Font('Segoe UI', $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $ink = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        $format = New-Object System.Drawing.StringFormat
        try {
          $format.Alignment = [System.Drawing.StringAlignment]::Center
          $format.LineAlignment = [System.Drawing.StringAlignment]::Center
          $format.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
          $box = New-Object System.Drawing.RectangleF([single](-1.0 * $scale), [single](-1.6 * $scale), [single](34.0 * $scale), [single](34.0 * $scale))
          $g.DrawString($label, $font, $ink, $box, $format)
        } finally {
          $format.Dispose(); $ink.Dispose(); $font.Dispose()
        }
        $stream = New-Object System.IO.MemoryStream
        try {
          $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
          $frames.Add($stream.ToArray())
        } finally { $stream.Dispose() }
      } finally {
        $g.Dispose(); $bitmap.Dispose()
      }
    }

    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    try {
      $bw.Write([UInt16]0)
      $bw.Write([UInt16]1)
      $bw.Write([UInt16]$frames.Count)
      $offset = 6 + 16 * $frames.Count
      for ($i = 0; $i -lt $frames.Count; $i++) {
        $size = $sizes[$i]
        $bytes = $frames[$i]
        $bw.Write([byte]$size)
        $bw.Write([byte]$size)
        $bw.Write([byte]0)
        $bw.Write([byte]0)
        $bw.Write([UInt16]1)
        $bw.Write([UInt16]32)
        $bw.Write([UInt32]$bytes.Length)
        $bw.Write([UInt32]$offset)
        $offset += $bytes.Length
      }
      foreach ($bytes in $frames) { $bw.Write($bytes) }
      $bw.Flush()
      [System.IO.File]::WriteAllBytes((Join-Path $dir "$n.ico"), $ms.ToArray())
    } finally {
      $bw.Dispose(); $ms.Dispose()
    }
  }
  Write-Output "$($entry.Key): generated 100 icons"
}
