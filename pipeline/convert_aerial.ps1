# Unzip the Environment Agency downloads in data\raw\aerial and convert ECW photos to GeoTIFF.
# Needs OSGeo4W GDAL with the ECW plugin (C:\OSGeo4W). Usage: pwsh pipeline\convert_aerial.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$raw = Join-Path $root 'data\raw\aerial'
$out = Join-Path $raw 'tif'
New-Item -ItemType Directory -Force $out | Out-Null

foreach ($zip in Get-ChildItem $raw -Filter *.zip | Where-Object Name -ne 'helvellyn_patch.zip') {
    $dest = Join-Path $raw ('unzipped\' + $zip.BaseName)
    if (-not (Test-Path $dest)) {
        New-Item -ItemType Directory -Force $dest | Out-Null
        Expand-Archive -Path $zip.FullName -DestinationPath $dest
        Write-Host "unzipped $($zip.Name)"
    }
}

$files = Get-ChildItem (Join-Path $raw 'unzipped') -Recurse -Include *.ecw, *.tif -File -ErrorAction SilentlyContinue
foreach ($f in $files) {
    $target = Join-Path $out ($f.BaseName + '.tif')
    if (Test-Path $target) { continue }
    if ($f.Extension -eq '.ecw') {
        # keep RGB (bands 1-3) and near-infrared (band 4) as a compressed GeoTIFF
        cmd /c "call C:\OSGeo4W\bin\o4w_env.bat >nul && gdal_translate -q -a_srs EPSG:27700 -of GTiff -co COMPRESS=DEFLATE -co TILED=YES -co BIGTIFF=IF_SAFER `"$($f.FullName)`" `"$target`""
    } else {
        Copy-Item $f.FullName $target
    }
    Write-Host "converted $($f.Name)"
}
Get-ChildItem $out | Select-Object Name, @{n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }
