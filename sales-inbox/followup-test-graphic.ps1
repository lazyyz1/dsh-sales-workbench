$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$points=@(Get-Content -LiteralPath 'draft.json' -Raw | ConvertFrom-Json | Select-Object -ExpandProperty timeline)
$width=1360
$height=128+($points.Count*110)+24
$bitmap=[System.Drawing.Bitmap]::new($width,$height)
$graphics=[System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode=[System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint=[System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
function Ink([string]$color){ [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($color)) }
function Paint([string]$color,[int]$x,[int]$y,[int]$w,[int]$h,[switch]$circle){
  $brush=Ink $color
  try { if($circle){$graphics.FillEllipse($brush,$x,$y,$w,$h)}else{$graphics.FillRectangle($brush,$x,$y,$w,$h)} } finally {$brush.Dispose()}
}
function Caption([string]$text,[int]$size,[string]$color,[single]$x,[single]$y,[switch]$bold){
  $style=if($bold){[System.Drawing.FontStyle]::Bold}else{[System.Drawing.FontStyle]::Regular}
  $font=[System.Drawing.Font]::new('Microsoft YaHei',$size,$style,[System.Drawing.GraphicsUnit]::Pixel)
  $brush=Ink $color
  try { $graphics.DrawString($text,$font,$brush,$x,$y) } finally {$font.Dispose();$brush.Dispose()}
}
try {
  $graphics.Clear([System.Drawing.ColorTranslator]::FromHtml('#F1F5FA'))
  Paint '#142640' 0 0 $width 106
  Paint '#37B9AC' 0 102 $width 4
  Caption '沟通时间线' 43 '#FFFFFF' 54 22 -bold
  Caption '企微私聊 · UTC+8' 25 '#C8D7E8' 1054 43
  Paint '#C5D5E8' 293 163 4 ((($points.Count-1)*110)+7)
  for($index=0;$index -lt $points.Count;$index++){
    $point=$points[$index]
    $top=128+110*$index
    $accent=if($point.speaker -eq '客户'){'#087B71'}else{'#246FAD'}
    Paint '#FFFFFF' 325 $top 981 94
    Paint $accent 325 $top 5 94
    Paint '#F1F5FA' 279 ($top+23) 32 32 -circle
    Paint $accent 287 ($top+31) 16 16 -circle
    Caption $point.at.Substring(0,10).Replace('-','/') 30 '#233B56' 54 ($top+13) -bold
    Caption $point.at.Substring(11) 24 '#53677F' 54 ($top+55)
    Caption $point.label 32 '#142640' 358 ($top+9) -bold
    Caption $point.detail 26 '#405772' 358 ($top+52)
  }
  $bitmap.Save((Join-Path (Get-Location) 'timeline.png'),[System.Drawing.Imaging.ImageFormat]::Png)
} finally {$graphics.Dispose();$bitmap.Dispose()}
