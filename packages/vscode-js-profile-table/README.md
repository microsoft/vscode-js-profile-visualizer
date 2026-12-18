# Table Visualizer for JavaScript Profiles

View JavaScript and Node.js CPU profiles, heap profiles and heap snapshots as sortable, filterable tables in VS Code. The extension handles profiles of any size: the profile is parsed by a fast WebAssembly model in a background worker, and the view only loads the rows you look at.

![The CPU profile table in bottom-up view, with the callers and callees of the selected function](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-table/resources/table-cpu.png)

For a graphical view of the same profiles, install the companion [Flame Chart Visualizer for JavaScript Profiles](https://marketplace.visualstudio.com/items?itemName=ms-vscode.vscode-js-profile-flame) extension.

## Opening a profile

The extension is the default editor for these files:

| File | Produced by |
| --- | --- |
| `.cpuprofile` | CPU profile: the [JavaScript debugger](https://github.com/microsoft/vscode-js-debug), `node --cpu-prof`, or the inspector `Profiler.stop` command |
| `.heapprofile` | Sampling heap profile: the JavaScript debugger, the DevTools **Memory** panel ("Allocation sampling"), or `node --heap-prof` |
| `.heapsnapshot` | Heap snapshot: the JavaScript debugger, the DevTools **Memory** panel, `node --heapsnapshot-signal`, or `v8.writeHeapSnapshot()` |
| `Trace-*.json`, `*.trace.json`, `*.json.gz` | Browser performance trace: the DevTools **Performance** panel, chrome://tracing, Node.js `--trace-events`, or VS Code (see [Performance traces](#performance-traces)) |

Gzipped profiles (`.cpuprofile.gz`, `.heapprofile.gz`, `.heapsnapshot.gz`) open the same way.

To record one in VS Code, start debugging a Node.js or browser target, then run **Debug: Take Performance Profile** from the Command Palette or the Call Stack view. Choose CPU profile, heap profile or heap snapshot. When the profile is saved, it opens in this table.

If a file opens in a different editor, run **View: Reopen Editor With...** and select **CPU Profile**, **Heap Profile**, **Heap Snapshot** or **Browser Performance Trace**.

The extension also works in [vscode.dev](https://vscode.dev), on remote workspaces, and in untrusted and virtual workspaces.

## CPU and heap profiles

The table lists functions with their **self** time or size (spent in the function itself) and **total** time or size (including the functions it calls), each with a percentage of the whole profile. Recursive functions are counted once, so totals never exceed 100%.

- **Bottom-Up** (the default) lists the functions with the highest self time first. Expand a function to see the call paths that led to it. This is the quickest way to find hot spots.
- **Top-Down** starts from the program's entry points. Expand a function to see the functions it calls.
- Select a column header to sort by self, total or name.
- Select the **Show callers & callees** button on a row to open a panel with every function that calls it and every function it calls, aggregated across the whole profile. Select a function in the panel to navigate to it, and use the back button to return.
- Select a file name, or press **Enter** on a row, to open the source at that function. Hold **Ctrl**/**Cmd** or **Alt** to open it to the side.
- The flame button in the toolbar reopens the profile in the flame chart (this needs the flame chart extension).

After you open a profile, code lenses show the self and total time (or size) above each function in your source files. Run **Clear Profile Code Lenses** to hide them.

## Heap snapshots

![The heap snapshot table with an expanded constructor and the retainers of the selected object](https://raw.githubusercontent.com/microsoft/vscode-js-profile-visualizer/main/packages/vscode-js-profile-table/resources/table-heapsnapshot.png)

The snapshot view matches the **Summary** view of the DevTools Memory panel. It groups objects by constructor, and for each object it shows the distance from the GC roots, the **shallow size** (the object's own size) and the **retained size** (the memory freed if the object were collected). Detached DOM nodes are highlighted.

- Expand a constructor to list its objects, and expand an object to see the objects it references.
- Select an object to show its **retainers** (the objects that keep it alive) in the lower panel. Expand them to follow the retaining path back to the GC roots.
- Select the graph icon on an object to open its retainers as a graph (this needs the flame chart extension).

## Performance traces

The table shows the JavaScript call trees of browser performance traces: recordings from the Performance panel of Chrome DevTools (**Save profile…**), chrome://tracing, Node.js `--trace-events`, or VS Code, in the Trace Event Format.

- Files named `Trace-*.json` or `*.trace.json` (as DevTools saves them), and gzipped JSON (`*.json.gz`), open in the table by default. Gzipped files that turn out not to be traces open in VS Code's default editor instead.
- To open any other `.json` file as a trace, right-click it in the Explorer (or its editor tab) and select **Open as Browser Performance Trace**, or run **View: Reopen Editor With...** and select **Browser Performance Trace**. Plain JSON files still open in the text editor by default.
- Pick a thread in the toolbar (**Thread**) to see the call tree of its CPU samples. Only threads with JavaScript samples can be selected (record with the **JavaScript samples** setting of DevTools enabled, the default).
- Everything else works like for CPU profiles: bottom-up and top-down views, callers and callees, filtering, and opening source files. The flame button opens the trace's timeline (this needs the flame chart extension).

## Keyboard

| Key | Action |
| --- | --- |
| **Up** / **Down**, **Page Up** / **Page Down**, **Home** / **End** | Move the selection |
| **Right** / **Left** | Expand / collapse, or move to the first child / the parent |
| **Space** | Toggle expansion |
| **\*** | Expand all siblings |
| **Enter** | Open the function's source (CPU and heap profiles) or toggle expansion |

## Filtering

Type in the filter box to show only matching rows, along with their parents and children. Plain text matches function names, URLs and file paths (or object names in heap snapshots). The **Aa** and **.\*** buttons toggle case sensitivity and regular expressions, and the **?** button shows the columns you can filter on for the current file.

To filter on a column, use `@column<operator>value`. Terms separated by spaces must all match:

| Column | Applies to | Type |
| --- | --- | --- |
| `@function`, `@url`, `@path`, `@line` | CPU and heap profiles | function name, script URL, source path, line number |
| `@selfTime`, `@totalTime` | CPU profiles | number, in microseconds |
| `@selfSize`, `@totalSize` | heap profiles | number, in bytes |
| `@name` (or `@object`), `@type`, `@id` | heap snapshots | object name, V8 node type (such as `object`, `closure`, `string` or `native`), heap object id (the `@123` shown in the table) |
| `@selfSize`, `@retainedSize`, `@detached` | heap snapshots | number, in bytes; `@detached=1` for detached DOM nodes |

| Operators | |
| --- | --- |
| `=` (or `:`), `!=` (or `<>`), `<`, `<=`, `>`, `>=` | numbers |
| `=` (or `:`), `!=`, `~=` (regular expression, such as `/^get/i`) | text |

Quote values that contain spaces. For example:

- `render @selfTime>1000` shows functions matching "render" with more than 1 ms of self time.
- `@path~=/node_modules/ @totalTime>=50000` shows dependencies that account for at least 50 ms.
- `@detached=1 @retainedSize>1000000` shows detached DOM nodes that retain more than 1 MB.
- `@type=closure @retainedSize>100000` shows functions that retain more than 100 kB.

## Feedback

Report issues on [GitHub](https://github.com/microsoft/vscode-js-profile-visualizer/issues).
