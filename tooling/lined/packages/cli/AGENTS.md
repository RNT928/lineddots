<!--LINED START-->

# Using Lined, the Unified Toolchain for the Web

This project is using Lined, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Lined wraps runtime management, package management, and frontend tooling in a single global CLI called `lined`. Lined is distinct from Vite, and it invokes Vite through `lined dev` and `lined build`. Run `lined help` to print a list of commands and `lined <command> --help` for information about a specific command.

Docs are local at `node_modules/lined/docs` or online at https://lineddots.up.railway.app/guide/.

## Built-in Commands vs Scripts

`lined <name>` runs a built-in command. `lined run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `lined dev` and `lined run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `lined run <name>` when the project defines a script or task with that name.

## Running Scripts

Run TypeScript and JavaScript files with `linedx <file>`, for example `linedx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `linedx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `lined node <file>` runs plain Node.js.

## Tool Versions

Run `lined toolchain` to show versions and relationships in the active Lined
release. Add a tool name to select part of the graph. For example, run
`lined toolchain vite`. Use `--global` to ignore the local `lined` package. Use
`lined why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `lined install` after pulling remote changes and before getting started.
- [ ] Run `lined check` and `lined test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `lined run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `lined env doctor` and include its output when asking for help.

<!--LINED END-->
