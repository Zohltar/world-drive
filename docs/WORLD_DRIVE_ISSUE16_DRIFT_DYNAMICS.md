# Issue #16 — fleet drift dynamics investigation

Human FAIL, 2026-12-02: J-turn initial spin difficult; user clarifies general drift physics inadequate regardless of vehicle. O2 performance observation ~280 FPS, not a physics acceptance. Keep optimization candidate isolated and do not merge without its own validation.

## Evidence from R1
Diagnostic run 46950478751 / job 143709958361 at fad6eb94e4bd2df7e7247a69a0140095a6873a8b completed. Flat road, 36 km/h reverse entry, steering after 0.25 s, coasting, full input; six vehicles reach 90° body rotation at all 60/120/280 Hz. At 280 Hz elapsed times including 0.25 s pre-steer: i3 1.232 s, WRX 1.300, Civic 1.382, Sonata 1.521, ID4 1.525, Countach 1.229. These are NOT proof of a J-turn: body heading is not physical sideslip. Earlier raw axis-angle maximum can confuse 180° aligned reverse with actual lateral slip. All six use the default 36 km/h reverse cap in this harness. The published R19 tests are not sufficient to establish real breakaway. No large frame-rate dependence found in this single synthetic scenario.

## R2 diagnostic matrix
Use the real base driving runtime, actual vehicle profiles and tire models, 20 Hz aggregate solver and existing 120 Hz per-wheel solver. Measure true travel-axis sideslip, independent momentum heading, signed body speed, yaw, rack angle, front/rear slip and recovery over time. Six cars, 10 maneuvers, 3 frame rates: reverse entry at 25/30/36 km/h, reverse torque, lower grip, handbrake release, powered exit, power oversteer, lift-off and normal steering control. Fixed keyboard rack input and idealized flat road/contact/transmission I/O: not full browser replication. The final control scenario uses full keyboard input, not a gentle analog corner. No physics modifications yet.

## Next correction gate
Inspect actual time series for too little momentum separation, rear/front slip balance, kinematic target suppressing physical yaw, force blending, speed representation and recovery. Derive one causal correction with paired regression tests; do not universally lower grip or make spin automatic. Preserve normal steer/understeer, ABS/no-ABS trail braking, vehicle differences, slope contact, handbrake and post-180 drive. Human validation required, including actual reverse input and recovery. Main/dev unchanged. Separate candidate based on O2.
