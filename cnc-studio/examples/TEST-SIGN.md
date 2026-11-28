# First cut: the Stage 2 test sign

A small sign that exercises every 2D operation: V-carved text, an engraved
border, two round pockets, two drilled holes, and a cut-out with tabs.
About 22 minutes of cutting in total.

**You need:** a 12" long piece of 1×6 pine (actually 5.5" × 0.75"), a 60° V-bit,
and a 1/4" flat end mill with at least 0.8" of cutting flute.

## Before you start

1. **Spindle:** the machine profile is set to "spindle set by hand". Each file
   starts by lifting the bit and then **pausing** with the message *START THE
   SPINDLE BY HAND at about 10000 RPM*. Set the speed, switch the spindle on, then
   press **Resume / Cycle Start** in your sender. Switch it off when the file ends.
2. **Measure the 1/4" end mill.** The cutting part must be at least 0.8" long,
   because the cut-out goes 0.77" deep. If it's shorter, open the project, go to
   **Toolpaths → Tools → 1/4" flat end mill**, and type the real flute length.
   The app will then refuse to export if the bit is too short.
3. **Clamp the board outside the cut-out line.** The cut-out runs 1/2" in from
   every edge (the outer rounded rectangle), so keep clamps and screws in the
   outer 3/8" of the board. Keep clamps lower than 0.2" above the board, or raise
   **Safe height**.

## Make the G-code

1. Start the app (`npm start`) and open **test-sign**.
2. Click the **Toolpaths** tab. You should see "✓ All safety checks passed".
3. Click **Simulate in 3D** to see the finished board.
4. Click **Export G-code**. You get two files in `projects/test-sign-gcode/`:
   * `test-sign_01_60deg-v-bit.nc` (about 12 min)
   * `test-sign_02_1-4in-flat-end-mill.nc` (about 10 min)

## Cut it

1. Put the board on the machine with its long side along X.
2. **File 1, 60° V-bit:** jog to the **lower-left corner of the board** and zero X
   and Y. Lower the bit until it just touches the top of the board and zero Z.
   Run the file. The machine lifts 0.2" and pauses: start the spindle, then press
   Resume.
3. **File 2, 1/4" end mill:** change the bit. **Do not touch X/Y.** Zero Z again on
   the top of the board, then run the file.
4. When it finishes, the sign is held by 4 small tabs. Cut them with a utility
   knife or a flush-cut saw and sand them flush.

**Have your hand near the feed-hold / stop button** for the first minute of each
file, and check that the first plunge lands where you expect: for file 1 that's
the left side of the lettering.
