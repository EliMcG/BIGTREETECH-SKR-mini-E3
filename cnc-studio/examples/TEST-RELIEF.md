# First 3D cut: the foam test relief

A domed star rising out of a soft pillow-shaped oval, 0.45" tall, carved in
insulation foam. It tests 3D roughing and 3D finishing. About 32 minutes.

**You need:** a 6" × 4" piece of 1" thick XPS insulation foam (the pink or blue
board), a 1/4" flat end mill, and a 1/8" ball nose (at least 0.5" of flute).
Foam is soft, so this is a safe first 3D test, and the feeds are set higher for it (80 in/min).

## Make the G-code

1. Start the app and open **foam-relief**.
2. **3D Relief** tab: see the model. **Toolpaths** tab: "✓ All safety checks passed".
3. **Simulate in 3D**, then **Export G-code**. Two files go to `projects/foam-relief-gcode/`:
   * `foam-relief_01_1-4in-flat-end-mill.nc`: 3D rough, about 8 min
   * `foam-relief_02_1-8in-ball-nose.nc`: 3D finish, about 24 min

## Cut it

1. Stick the foam down with double-sided tape (clamps crush foam).
2. **File 1, 1/4" flat end mill:** zero X/Y on the **lower-left corner** of the foam,
   Z on the **top**. Run it. At the pause, set the spindle to about 10000 RPM, switch it on, and
   press Resume. It leaves the shape in steps, 0.02" oversize.
3. **File 2, 1/8" ball nose:** change the bit, **re-zero Z on the top of the foam**
   (an untouched corner is still at the original top), leave X/Y alone. Run it.
   It sweeps back and forth to give the smooth final surface.

The whole top of the foam is lowered to the base of the oval (0.45" down)
everywhere outside the oval. That's how a relief "rises off" the board.
