import AppKit
guard CommandLine.arguments.count == 3 else { fatalError("Usage: swift tests/native/compare.swift <captures-directory> <output.jpg>") }; let folder = CommandLine.arguments[1] + "/"
let names = ["Chat","Feed","Goals","Routines","Experiments"]
let canvas = NSImage(size:NSSize(width:1120,height:5*380+30))
canvas.lockFocus()
NSColor.white.setFill()
NSBezierPath(rect:NSRect(origin:.zero,size:canvas.size)).fill()
for (index,name) in names.enumerated() {
    for (side,prefix) in ["","Web-"].enumerated() {
        if let input = NSImage(contentsOfFile:folder + prefix + name + ".png") {
            input.draw(in:NSRect(x:side*560,y:(4-index)*380,width:560,height:380))
        }
    }
}
for (side,label) in ["Native Mac app","Website"].enumerated() {
    (label as NSString).draw(at:NSPoint(x:side*560+10,y:1906),withAttributes:[.font:NSFont.systemFont(ofSize:16,weight:.semibold),.foregroundColor:NSColor.black])
}
canvas.unlockFocus()
let png = NSBitmapImageRep(data:canvas.tiffRepresentation!)!.representation(using:.jpeg,properties:[.compressionFactor:0.83])!
try png.write(to:URL(fileURLWithPath:CommandLine.arguments[2]))
