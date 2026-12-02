# IDEAL FLOOR CRM — shared interface standard

The shared screen-only design layer lives at the end of public/ui-consistency.css. All 14 internal pages and the login page load it. Existing page-specific styles continue to control functional layout, map placement, tables, document editors, data density and state colors. No document/print changes. Public shared offers, public prices, privacy and OAuth information pages remain deliberately separate from the employee workspace.

- Brand: red affirmative actions, charcoal header gradient, warm neutral backgrounds.
- Typography: Onest with system fallbacks; consistent section/header hierarchy.
- Controls: 42px standard toolbar controls, 11px corners; compact inline editors are exempt.
- Cards: 16px corners and neutral borders; restrained shadows.
- Workspace tabs: consistent active/inactive contrast in light and dark themes.
- Dark theme: shared surface, foreground, accent and active-state tokens.
- Mobile: existing layout retained, consistent header rhythm, scrollable wide analytics tables.

New features should reuse these tokens rather than invent another palette. Screen-only rules must not affect sales printing, reclamation documents or contracts. Browser regression tests use actual static page HTML, local styles and generated fixture content, not production data or authenticated interaction. They do not replace manual visual verification of real populated screens.
