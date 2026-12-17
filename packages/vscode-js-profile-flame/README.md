# Flame Chart Visualizer for JavaScript Profiles

View JavaScript and Node.js CPU and heap profiles as interactive flame charts, explore what keeps objects alive in heap snapshots, and watch CPU and memory usage live while you debug. Charts are drawn with WebGL, and profiles are parsed by a WebAssembly model in a background worker, so large profiles stay responsive.

![Chronological flame chart of a CPU profile, with details of the selected frame](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-flame/resources/flame-chrono.png)

This extension works with the [Table Visualizer for JavaScript Profiles](https://marketplace.visualstudio.com/items?itemName=ms-vscode.vscode-js-profile-table), which is the default editor for profile files. Install both.

## Opening a profile

You can open `.cpuprofile` files (CPU profiles) and `.heapprofile` files (sampling heap profiles) as flame charts. To record one in VS Code, start debugging a Node.js or browser target with the [JavaScript debugger](https://github.com/microsoft/vscode-js-debug). Then run **Debug: Take Performance Profile** from the Command Palette or the Call Stack view, or select the record button in the Realtime Performance view. Profiles from `node --cpu-prof`, `node --heap-prof` and the browser DevTools work too.

Profiles open in the table by default. To switch to the flame chart, select the 🔥 button in the table's toolbar, or run **View: Reopen Editor With...** and select the flame graph visualizer. The table button in the chart's toolbar switches back.

The extension also works in [vscode.dev](https://vscode.dev), on remote workspaces, and in untrusted and virtual workspaces.

## Flame chart

Each box is a function call. Its width is the time (or for heap profiles, the memory allocated) spent in it and the functions it calls, and the functions it calls are drawn below it. Boxes are colored by category, as shown in the legend: **your code**, **node_modules**, **runtime / native** code, and **garbage collection**. The chart follows your color theme.

The toolbar has two layouts:

- **Chronological** (CPU profiles only) shows call stacks over time, the way the program ran.
- **Left Heavy** merges identical call stacks and sorts them with the heaviest on the left. This works like a graphical top-down table, and is the clearest view of where time goes when a profile has many short, similar stacks, such as a web server. Heap profiles always use this layout.

![Left-heavy flame chart of the same profile](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-flame/resources/flame-leftheavy.png)

### Mouse

| Gesture | Action |
| --- | --- |
| Wheel or pinch | Zoom around the cursor |
| Drag | Pan |
| **Shift**+wheel | Pan horizontally |
| **Alt**+wheel | Scroll vertically through deep stacks |
| **Shift**+drag | Measure the time between two points |
| Click | Select a box and show its details |
| Double-click | Zoom to a box |
| **Ctrl**/**Cmd**+click | Open the function's source (add **Alt** to open it to the side) |

### Keyboard

With the chart focused:

| Key | Action |
| --- | --- |
| **Up** / **Down** | Select the caller / a callee |
| **Left** / **Right** | Select the previous / next box at the same depth |
| **Shift**+**Left** / **Right** | Pan |
| **+** / **-** | Zoom in / out |
| **0** | Reset the zoom |
| **Enter** | Zoom to the selection (**Ctrl**/**Cmd**+**Enter** opens its source) |
| **Backspace** or **Alt**+**Left** | Go back to the previous selection |
| **Escape** | Clear the measurement or the selection |

The ⓘ button in the toolbar shows these shortcuts, and the zoom button resets the zoom.

### Details

Selecting a box opens a details panel with the function's self and total time (or size) and their share of the profile, its category and depth, and its full call stack. Select a frame in the stack to select that box in the chart, or use its file button to open the source. The panel also has buttons to zoom to the frame, go back to the previous selection, and close the panel.

### Filtering

Type in the filter box to highlight the matching functions, and the number of matches is shown next to the box. The filter uses the same query language as the table: plain text matches function names, URLs and paths, and `@column<operator>value` filters on a column. For example, `@selfTime>1000` matches functions with more than 1 ms of self time, and `@path~=/node_modules/` matches dependencies. Select the **?** button in the filter box for the full list of columns. The [table extension's documentation](https://marketplace.visualstudio.com/items?itemName=ms-vscode.vscode-js-profile-table) describes the syntax.

## Performance traces

Performance traces open in a timeline: recordings from the Performance panel of Chrome DevTools (**Save profile…**), chrome://tracing, Node.js `--trace-events`, and VS Code traces, in the Trace Event Format.

- Files named `Trace-*.json`, `Trace-*.json.gz`, `*.trace.json` or `*.trace.json.gz` (as DevTools saves them) open in the timeline by default. Gzipped traces are read directly.
- To open any other `.json`, `.json.gz` or `node_trace.*.log` file as a trace, right-click it in the Explorer (or the editor tab) and select **Open as Performance Trace**, or use **Reopen Editor With… > Performance Trace Timeline (any JSON file)**. Files that aren't traces show an error, and plain JSON files still open in the text editor by default.
- Select the table icon to see the call tree of a thread's JavaScript samples in the table (this needs the table extension). Both views share the parsed trace.

The timeline is laid out like the DevTools Performance panel:

- The **overview** at the top shows the activity of the selected thread by category, with page markers and long tasks. Drag across it to zoom to a range, and double-click it to show the whole trace again.
- The **Timings** track shows navigation and page load markers (FP, FCP, LCP, DCL, Load) as flags, `performance.mark()` calls as ticks, and `performance.measure()` calls as bars. The **Interactions** track shows each user interaction with its input delay, processing time and presentation delay; interactions slower than 200 ms are highlighted.
- Each **thread** has a track of its tasks and events, colored by category (Scripting, Rendering, Painting, Loading, GPU, System), with the JavaScript functions from the CPU samples nested inside them. Function boxes are orange for your code, teal for `node_modules`, and grey-blue for native code. Long tasks show a red triangle and red hatching past 50 ms, and other warnings, such as forced reflows, show a red triangle. The main thread is expanded; select a track's header to expand or collapse it, and use the threads button in the toolbar to hide tracks.
- Zoom with the mouse wheel or a pinch, or with **W** and **S**; pan by dragging or with **A** and **D**. **Shift**+drag measures a span, **0** shows the whole trace, and **Escape** clears the selection.
- Hover an event to see its duration and self time. Select it to see its details below: category, start, duration, self time, arguments, warnings, and its stack. For a JavaScript function, its source link opens the file (or **Ctrl**/**Cmd**+click the box). Double-click an event to zoom to it.
- The panel at the bottom covers the selected event, or the visible range when nothing is selected, on the selected thread: **Summary** breaks the time down by category and lists the events with the most self time, and **Bottom-Up** and **Call Tree** show the JavaScript functions sampled in that range.
- The filter dims the events and functions whose names don't match.

## Heap snapshot retainers

Open a `.heapsnapshot` file (it opens in the table), then select the graph icon beside an object to see what keeps it alive. The object is at the top, and the objects that retain it are drawn below it, back toward the GC roots.

![Retainers graph of an object in a heap snapshot](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-flame/resources/retainers.png)

- Click a retainer to show its sizes, distance and the edge it retains through, along with the retainer path to the inspected object. Double-click it, or press **Enter**, to zoom into it.
- Select **+ retainers** below an object to load its retainers, or **+N more** to show retainers that were hidden. Use **-** and **+** in the toolbar to change how many levels load at once.
- Select **Show its retainers** in the details panel to inspect that object instead, and the back button to return.
- Use the arrow keys to move between objects, and **Escape** to clear the selection.

## Realtime Performance view

While you debug a JavaScript target (a launch type of `node`, `chrome`, `msedge`, `extensionHost`, or their `pwa-` prefixed versions), the Realtime Performance view in the Run and Debug view shows live statistics:

![The Realtime Performance view](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-flame/resources/realtime-view.png)

For Node.js, it shows CPU and heap usage. For browsers, it also shows the DOM node count, restyles per second and relayouts per second. Select the labels below the chart to show or hide series. The view's title bar has buttons to show each series on its own chart and to take a profile of the running program.

| Setting | Description |
| --- | --- |
| `debug.flameGraph.realtimePollInterval` | How often (in seconds) to refresh statistics from the runtime. |
| `debug.flameGraph.realtimeViewDuration` | How much time (in seconds) to keep in the graph. |
| `debug.flameGraph.realtimeEasing` | Whether to animate the realtime graph. |

## Feedback

Report issues on [GitHub](https://github.com/microsoft/vscode-js-profile-visualizer/issues).
