// JXA：用 NSWorkspace 取已安装应用的系统图标，各导出一张 1024px PNG。
ObjC.import("AppKit");
function run(argv) {
  const out = argv[0];
  for (const pair of argv.slice(1)) {
    const i = pair.indexOf("=");
    const key = pair.slice(0, i), path = pair.slice(i + 1);
    const icon = $.NSWorkspace.sharedWorkspace.iconForFile(path);
    const size = 1024;
    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
    rep.setSize($.NSMakeSize(size, size));
    $.NSGraphicsContext.saveGraphicsState;
    $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
    icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, $.NSCompositingOperationCopy, 1);
    $.NSGraphicsContext.restoreGraphicsState;
    rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(`${out}/${key}.png`, true);
    console.log("exported " + key);
  }
}
