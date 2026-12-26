// A box with a friction-fit lid. Every size is a variable, so a change is one number.
// Shows the habits to keep: named dimensions, one clearance value, chamfers instead of overhangs,
// and both parts laid flat for printing without supports.

/* [What goes inside] */
inner_x = 60;      // mm
inner_y = 40;
inner_z = 25;

/* [Print settings this depends on] */
wall = 2;          // about 4 walls with a 0.4 mm nozzle
floor_z = 1.6;     // whole layers at 0.2 mm
clearance = 0.2;   // gap per side between lid and box; raise it if the lid is tight
corner = 3;        // outside corner radius
lip = 5;           // how far the lid reaches inside
chamfer = 0.6;     // bottom edge, hides elephant's foot

$fn = 64;
outer = [inner_x + 2 * wall, inner_y + 2 * wall];
eps = 0.01;

module plate(size, r) {
  offset(r = r) square([size[0] - 2 * r, size[1] - 2 * r], center = true);
}

module slab(size, r, h) {           // rounded block with a chamfered bottom edge
  hull() {
    linear_extrude(eps) plate([size[0] - 2 * chamfer, size[1] - 2 * chamfer], max(r - chamfer, 0.1));
    translate([0, 0, chamfer]) linear_extrude(h - chamfer) plate(size, r);
  }
}

module box() {
  difference() {
    slab(outer, corner, floor_z + inner_z);
    translate([0, 0, floor_z]) linear_extrude(inner_z + 1) plate([inner_x, inner_y], max(corner - wall, 0.5));
  }
}

module lid() {                      // printed upside down: the top face is on the bed
  slab(outer, corner, floor_z);
  translate([0, 0, floor_z - eps]) linear_extrude(lip) difference() {
    plate([inner_x - 2 * clearance, inner_y - 2 * clearance], max(corner - wall, 0.5));
    plate([inner_x - 2 * clearance - 2 * wall, inner_y - 2 * clearance - 2 * wall], 0.5);
  }
}

box();
translate([0, outer[1] + 8, 0]) lid();
