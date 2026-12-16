# Change Log

## [Unreleased]

The table and flame chart visualizers are rebuilt on a new engine. Profiles are now parsed and queried by Rust models compiled to WebAssembly, which run in a background worker. Views only load the rows and flame chart boxes they show, so large profiles open quickly and use far less memory. A 15 MB CPU profile that used to take seconds and gigabytes of memory to show as a table now opens in well under a second.

### Table

- Added a **Top-Down** call tree next to the **Bottom-Up** view, which is the default and lists functions by self time (#106).
- Added a callers and callees panel for any function, aggregated across the whole profile (#13).
- Totals are now correct for recursive functions: a sample is never counted twice (#173).
- Self and total values show their percentage of the profile as a number (#93).
- The heap snapshot table now matches the DevTools summary view, with distances, DevTools-compatible class names and retained sizes, highlighted detached DOM nodes, and a retainers panel for the selected object.
- Heap snapshots that failed to load, such as the one in #183, now open, and snapshots of nearly 1 GB load without running out of memory.
- Added keyboard navigation, column sorting, paging for very large trees, and load progress and error states.

### Flame chart

- Rewrote the flame chart. It draws with WebGL (or canvas as a fallback), loads more detail as you zoom, and supports wheel and pinch zoom, drag to pan, and keyboard navigation and zoom.
- Added **Shift**+drag to measure a time span (#103), and time grid lines that extend down the whole chart (#102).
- Added a details panel with self and total time and their percentages (#93) and the full stack. Clicking a frame in the stack selects it, and its file button opens the source (#97). **Backspace** returns to the previous selection (#124), and the tooltip no longer hides behind the panel (#123).
- Boxes are colored by category (your code, node_modules, runtime / native, garbage collection), with a legend, and anonymous functions are muted (#88).
- Rewrote the heap snapshot retainers graph, which now shows retainer paths, loads more retainers or levels on demand, and has back navigation.

### Both

- Added a query language for filtering. Free text matches names and paths, and `@column<op>value` filters on a column, for example `@selfTime>1000`. Matches are highlighted, the number of matches is shown, and the **?** button lists the columns (#92).
- Opening a profile in both the table and the flame chart parses it only once.
- Improved the extension READMEs (#108).
- All profile kinds open in VS Code for the web, including vscode.dev.

## 1.0.0

- Initial release