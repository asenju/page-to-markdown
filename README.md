# Page to Markdown

[![Tests](https://github.com/asenju/page-to-markdown/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/asenju/page-to-markdown/actions/workflows/tests.yml)

Save a web page or a selected passage as Markdown. Edit the text in Chrome, then copy it into your notes or download a `.md` file. The extension runs locally without an account or API key.

![Page to Markdown showing an editable preview in Chrome](docs/preview.png)

## Install in Chrome

1. [Download Page to Markdown for Chrome](https://github.com/asenju/page-to-markdown/releases/latest/download/page-to-markdown.zip) and extract the ZIP, or clone this repository. There’s no build step.
2. Open `chrome://extensions` in Chrome 109 or later and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder that contains `manifest.json`.
4. Open Chrome's Extensions menu and pin **Page to Markdown** for quick access.

## Save your first page

1. Open an article. If you only want one passage, select it first.
2. Click **Page to Markdown** in the toolbar. Review the preview and edit the text or filename.
3. Choose **Copy Markdown** to paste it elsewhere or **Download .md** to save a file.

For long pages, the preview shows the beginning. Choose **Edit full text** to see the rest. Copy and download include the full capture.

In the popup, press `Ctrl+S` to download or `Ctrl+Shift+C` to copy. On a Mac, use `Cmd` in place of `Ctrl`. You can assign a shortcut to open the popup at `chrome://extensions/shortcuts`.

## Privacy and drafts

The extension gets temporary access to the active tab when you open it. It converts the page in your browser and makes no network requests. It uses Chrome's local storage for settings and drafts, and Chrome's downloads API to save files.

**Check the source URL before sharing a file.** Even a selected passage includes the page title and source link. The extension removes common tracking parameters by default, but other query parameters and fragments can contain private information. Turning off the YAML header leaves the source link in the body.

When you edit the text or filename, the extension saves a draft on this device under the exact URL, including its query and fragment. Reopen the popup at that URL to resume editing. **Capture fresh** asks before replacing your edits.

- The extension keeps up to 20 drafts within 4 MiB. When it reaches either limit, it removes the oldest drafts first. If a draft is too large, copy or download it before closing the popup.
- Turn off **Settings > Save drafts** to stop saving and restoring edits. Turning it off or choosing **Reset to defaults** leaves existing drafts on the device.
- Choose **Settings > Delete saved drafts** to remove every saved draft. A popup that is still open can save its draft again if you keep editing.

## Customize the export

Open **Settings** in the popup. Capture and formatting changes apply to the next capture.

- **Capture** uses selected text by default. Content hidden on the page is always left out. Turn on **Clean mode** to also skip navigation, headers, footers, sidebars and fully transparent content. Large pages show progress and a cancel button by default.
- **Markdown** includes a YAML header and image links by default. You can keep only the title and source in the header, omit it, use image alt text, drop images or add a table of contents. Code blocks keep language labels when the page supplies them.
- **Downloads** asks where to save the file. Turn on **Skip Save As** to save directly to `Downloads/Markdown/`. The default filename uses the page title or profile name. A custom template can combine `{title}`, `{site}` and `{date}` (UTC).

## Capture limits

The extension can only read content the page has loaded. Closed `<details>` sections are included, and so are closed accordions that follow the standard pattern (a button in a heading with `aria-expanded` and `aria-controls`). Other collapsed panels and inactive tabs are left out, so open them before capturing. Chrome blocks protected pages such as `chrome://` pages and the Chrome Web Store. The extension can read open shadow roots and accessible same-origin frames. It cannot read closed shadow roots or frames from another origin.

On LinkedIn, clear any text selection and expand the sections you need before opening the popup. Open the full **Skills** view to capture the skills loaded there. The export includes the profile text and a summary of available details such as name, headline, location, connection date and shared connections. LinkedIn can change its layout, so check the captured text if a summary field is missing.

## Development

With Node.js and npm installed, run the tests from the repository root.

```sh
npm test
```

The command runs the Node.js tests and checks the extension scripts for syntax errors. You can skip `npm install`.

## License

The extension uses the [MIT License](LICENSE). The bundled Inter and Playfair Display fonts use the [SIL Open Font License](fonts/OFL.txt).
