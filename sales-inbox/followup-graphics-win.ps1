param(
  [Parameter(Mandatory = $true)][string]$InputPath,
  [Parameter(Mandatory = $true)][string]$OutDir
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$spec = Get-Content -LiteralPath $InputPath -Raw -Encoding UTF8 | ConvertFrom-Json

function New-Color([string]$hex) {
  [System.Drawing.ColorTranslator]::FromHtml($hex)
}

function New-RoundPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $d = [Math]::Min($r * 2, [Math]::Min($w, $h))
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  if ($d -le 0) {
    $path.AddRectangle([System.Drawing.RectangleF]::new($x, $y, $w, $h))
    return $path
  }
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Fill-RoundRect($g, [string]$fillHex, [string]$borderHex, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r = 12, [float]$borderWidth = 1) {
  $path = New-RoundPath $x $y $w $h $r
  $brush = [System.Drawing.SolidBrush]::new((New-Color $fillHex))
  $pen = if ($borderHex) { [System.Drawing.Pen]::new((New-Color $borderHex), $borderWidth) } else { $null }
  try {
    $g.FillPath($brush, $path)
    if ($pen) { $g.DrawPath($pen, $path) }
  } finally {
    if ($pen) { $pen.Dispose() }
    $brush.Dispose()
    $path.Dispose()
  }
}

function New-Font([float]$size, [bool]$bold = $false) {
  $style = if ($bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  [System.Drawing.Font]::new('Microsoft YaHei', $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
}

function Measure-WrappedHeight($g, [string]$text, $font, [float]$maxWidth) {
  if ([string]::IsNullOrWhiteSpace($text)) { return 0 }
  $fmt = [System.Drawing.StringFormat]::GenericTypographic.Clone()
  $fmt.FormatFlags = [System.Drawing.StringFormatFlags]::LineLimit
  try {
    $size = $g.MeasureString($text, $font, [int][Math]::Max(40, $maxWidth), $fmt)
    return [Math]::Ceiling($size.Height)
  } finally { $fmt.Dispose() }
}

function Draw-Wrapped($g, [string]$text, $font, [string]$colorHex, [float]$x, [float]$y, [float]$w, [float]$h) {
  if ([string]::IsNullOrWhiteSpace($text)) { return }
  $brush = [System.Drawing.SolidBrush]::new((New-Color $colorHex))
  $fmt = [System.Drawing.StringFormat]::GenericTypographic.Clone()
  try {
    $rect = [System.Drawing.RectangleF]::new($x, $y, $w, [Math]::Max(20, $h))
    $g.DrawString($text, $font, $brush, $rect, $fmt)
  } finally {
    $fmt.Dispose()
    $brush.Dispose()
  }
}

function Render-SummaryCard($card, [string]$outFile) {
  $width = 1360
  $pad = 36
  $innerW = $width - $pad * 2
  $gap = 18

  # Measure pass using tiny scratch bitmap
  $tmpBmp = [System.Drawing.Bitmap]::new(16, 16)
  $mg = [System.Drawing.Graphics]::FromImage($tmpBmp)
  $mg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  $fTitle = New-Font 30 $true
  $fSubTitle = New-Font 18 $true
  $fCardTitle = New-Font 19 $true
  $fBody = New-Font 16 $false
  $fMeta = New-Font 15 $false

  try {
    $overviewLines = @($card.overviewLines)
    $overviewH = 26
    foreach ($line in $overviewLines) {
      $overviewH += (Measure-WrappedHeight $mg ("• " + $line) $fBody ($innerW - 44)) + 8
    }
    $overviewH = [Math]::Max(68, $overviewH + 10)

    $topCards = @($card.topCards)
    $col3W = [Math]::Floor(($innerW - $gap * 2) / 3)
    $topRowH = 160
    foreach ($c in $topCards) {
      $h = 54
      foreach ($item in @($c.items)) {
        $h += (Measure-WrappedHeight $mg ("• " + $item) $fBody ($col3W - 36)) + 8
      }
      if ($h + 18 -gt $topRowH) { $topRowH = $h + 18 }
    }

    $bottomCards = @($card.bottomCards)
    $col2W = [Math]::Floor(($innerW - $gap) / 2)
    $bottomRowH = 148
    foreach ($c in $bottomCards) {
      $h = 54
      foreach ($item in @($c.items)) {
        $h += (Measure-WrappedHeight $mg ("• " + $item) $fBody ($col2W - 36)) + 8
      }
      if ($h + 18 -gt $bottomRowH) { $bottomRowH = $h + 18 }
    }

    $height = 36 + 46 + 18 + $overviewH + 24 + 30 + $topRowH + 24 + 30 + $bottomRowH + 40
    $bmp = [System.Drawing.Bitmap]::new($width, [int]$height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
      $g.Clear((New-Color '#FFFFFF'))

      # Outer rounded container frame
      Fill-RoundRect $g '#FFFFFF' '#E3E8F0' 8 8 ($width - 16) ($height - 16) 16 1.5

      $y = 32
      Draw-Wrapped $g ([string]$card.headline) $fTitle '#142033' $pad $y ($innerW - 280) 42

      # Right badges (grade + stage)
      $badgeText = [string]$card.badge
      if ($badgeText) {
        $badgeW = [Math]::Min(260, [Math]::Max(120, $badgeText.Length * 14 + 30))
        $badgeX = $width - $pad - $badgeW
        Fill-RoundRect $g ([string]$card.badgeBg) ([string]$card.badgeBorder) $badgeX ($y + 4) $badgeW 34 17 1
        Draw-Wrapped $g $badgeText $fMeta ([string]$card.badgeColor) ($badgeX + 14) ($y + 11) ($badgeW - 28) 24
      }
      $y += 52

      # Grey overview strip (matching Feishu smart minutes top summary box)
      Fill-RoundRect $g '#F5F7FA' '#E5E9F2' $pad $y $innerW $overviewH 10 1
      $oy = $y + 14
      foreach ($line in $overviewLines) {
        $lh = Measure-WrappedHeight $g ("• " + $line) $fBody ($innerW - 44)
        Draw-Wrapped $g ("• " + $line) $fBody '#2B3A4E' ($pad + 20) $oy ($innerW - 40) ($lh + 6)
        $oy += $lh + 8
      }
      $y += $overviewH + 22

      # Section label 1
      Draw-Wrapped $g ([string]$card.topSectionLabel) $fSubTitle '#1F2D3D' $pad $y $innerW 26
      $y += 30

      # 3-column colored cards (blue / cyan / sage)
      $palettes3 = @(
        @{ bg = '#EEF5FF'; border = '#CFE2FF'; title = '#1D4ED8'; dot = '#2563EB' },
        @{ bg = '#ECF9FA'; border = '#C6EEF2'; title = '#0E7490'; dot = '#0891B2' },
        @{ bg = '#F2F9EC'; border = '#D3ECC0'; title = '#3F7D20'; dot = '#65A30D' }
      )
      for ($i = 0; $i -lt [Math]::Min(3, $topCards.Count); $i++) {
        $c = $topCards[$i]
        $p = $palettes3[$i]
        $cx = $pad + $i * ($col3W + $gap)
        Fill-RoundRect $g $p.bg $p.border $cx $y $col3W $topRowH 12 1
        Fill-RoundRect $g $p.dot $null ($cx + 16) ($y + 18) 8 8 4 0
        Draw-Wrapped $g ([string]$c.title) $fCardTitle $p.title ($cx + 32) ($y + 11) ($col3W - 48) 28
        $iy = $y + 48
        foreach ($item in @($c.items)) {
          $ih = Measure-WrappedHeight $g ("• " + $item) $fBody ($col3W - 36)
          Draw-Wrapped $g ("• " + $item) $fBody '#2C3E50' ($cx + 16) $iy ($col3W - 32) ($ih + 6)
          $iy += $ih + 8
        }
      }
      $y += $topRowH + 24

      # Section label 2
      Draw-Wrapped $g ([string]$card.bottomSectionLabel) $fSubTitle '#1F2D3D' $pad $y $innerW 26
      $y += 30

      # 2-column colored cards (peach / rose)
      $palettes2 = @(
        @{ bg = '#FFF6EB'; border = '#FDE1BE'; title = '#B45309'; dot = '#D97706' },
        @{ bg = '#FFF0F3'; border = '#FDD3DC'; title = '#BE123C'; dot = '#E11D48' }
      )
      for ($i = 0; $i -lt [Math]::Min(2, $bottomCards.Count); $i++) {
        $c = $bottomCards[$i]
        $p = $palettes2[$i]
        $cx = $pad + $i * ($col2W + $gap)
        Fill-RoundRect $g $p.bg $p.border $cx $y $col2W $bottomRowH 12 1
        Fill-RoundRect $g $p.dot $null ($cx + 16) ($y + 18) 8 8 4 0
        Draw-Wrapped $g ([string]$c.title) $fCardTitle $p.title ($cx + 32) ($y + 11) ($col2W - 48) 28
        $iy = $y + 48
        foreach ($item in @($c.items)) {
          $ih = Measure-WrappedHeight $g ("• " + $item) $fBody ($col2W - 36)
          Draw-Wrapped $g ("• " + $item) $fBody '#2C3E50' ($cx + 16) $iy ($col2W - 32) ($ih + 6)
          $iy += $ih + 8
        }
      }

      $bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
      return @{ width = $width; height = [int]$height }
    } finally {
      $g.Dispose()
      $bmp.Dispose()
    }
  } finally {
    $fTitle.Dispose(); $fSubTitle.Dispose(); $fCardTitle.Dispose(); $fBody.Dispose(); $fMeta.Dispose()
    $mg.Dispose(); $tmpBmp.Dispose()
  }
}

function Render-JourneyFlow($flow, [string]$outFile) {
  $steps = @($flow.steps)
  if ($steps.Count -eq 0) { return $null }
  $width = 560
  $pad = 24
  $boxW = $width - $pad * 2
  $stepH = 82
  $arrowGap = 28
  $headerH = 56
  $height = $headerH + $steps.Count * $stepH + ([Math]::Max(0, $steps.Count - 1) * $arrowGap) + 28

  $bmp = [System.Drawing.Bitmap]::new($width, [int]$height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $fHead = New-Font 20 $true
  $fLabel = New-Font 17 $true
  $fDetail = New-Font 14 $false
  $fDate = New-Font 13 $false
  $penArrow = [System.Drawing.Pen]::new((New-Color '#94A3B8'), 2)
  $brushArrow = [System.Drawing.SolidBrush]::new((New-Color '#94A3B8'))
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear((New-Color '#FFFFFF'))
    Fill-RoundRect $g '#FAFBFD' '#E3E8F0' 6 6 ($width - 12) ($height - 12) 14 1.2
    Draw-Wrapped $g ([string]$flow.title) $fHead '#142033' $pad 18 $boxW 30

    $tones = @{
      blue   = @{ bg = '#EFF6FF'; border = '#BFDBFE'; accent = '#2563EB' }
      teal   = @{ bg = '#ECFEFF'; border = '#A5F3FC'; accent = '#0891B2' }
      green  = @{ bg = '#F0FDF4'; border = '#BBF7D0'; accent = '#16A34A' }
      orange = @{ bg = '#FFF7ED'; border = '#FED7AA'; accent = '#EA580C' }
      rose   = @{ bg = '#FFF1F2'; border = '#FECDD3'; accent = '#E11D48' }
      purple = @{ bg = '#F5F3FF'; border = '#DDD6FE'; accent = '#7C3AED' }
      gray   = @{ bg = '#F8FAFC'; border = '#CBD5E1'; accent = '#475569' }
    }

    for ($i = 0; $i -lt $steps.Count; $i++) {
      $step = $steps[$i]
      $tone = if ($tones.ContainsKey([string]$step.tone)) { $tones[[string]$step.tone] } else { $tones['blue'] }
      $sy = $headerH + $i * ($stepH + $arrowGap)
      Fill-RoundRect $g $tone.bg $tone.border $pad $sy $boxW $stepH 12 1.2
      Fill-RoundRect $g $tone.accent $null $pad ($sy + 14) 5 ($stepH - 28) 3 0
      Draw-Wrapped $g ([string]$step.label) $fLabel $tone.accent ($pad + 18) ($sy + 10) ($boxW - 140) 24
      if ($step.at) {
        Draw-Wrapped $g ([string]$step.at) $fDate '#64748B' ($pad + $boxW - 124) ($sy + 13) 110 20
      }
      Draw-Wrapped $g ([string]$step.detail) $fDetail '#334155' ($pad + 18) ($sy + 38) ($boxW - 34) 38

      if ($i -lt $steps.Count - 1) {
        $cx = [float]($width / 2)
        $y1 = $sy + $stepH + 3
        $y2 = $sy + $stepH + $arrowGap - 7
        $g.DrawLine($penArrow, $cx, $y1, $cx, $y2)
        $pts = [System.Drawing.PointF[]]@(
          [System.Drawing.PointF]::new($cx - 5, $y2 - 2),
          [System.Drawing.PointF]::new($cx + 5, $y2 - 2),
          [System.Drawing.PointF]::new($cx, $y2 + 6)
        )
        $g.FillPolygon($brushArrow, $pts)
      }
    }

    $bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
    return @{ width = $width; height = [int]$height }
  } finally {
    $penArrow.Dispose(); $brushArrow.Dispose()
    $fHead.Dispose(); $fLabel.Dispose(); $fDetail.Dispose(); $fDate.Dispose()
    $g.Dispose(); $bmp.Dispose()
  }
}

$result = @{}
if ($spec.summaryCard) {
  $summaryPath = Join-Path $OutDir 'summary-card.png'
  $result.summaryCard = Render-SummaryCard $spec.summaryCard $summaryPath
}
if ($spec.journeyFlow) {
  $journeyPath = Join-Path $OutDir 'journey-flow.png'
  $meta = Render-JourneyFlow $spec.journeyFlow $journeyPath
  if ($meta) { $result.journeyFlow = $meta }
}
$result | ConvertTo-Json -Compress
