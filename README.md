# CSEC.303 | Pixel Art Creator

A static browser-based activity for the CSEC303 Digital Image Processing take-home exercise.

## Current Features

- Full-screen, canvas-first editor. **Tools** and **Outputs** open as toggleable overlay drawers so the pixel canvas keeps almost the entire screen.
- Upload PNG, JPG, or WEBP images as tracing/reference backgrounds.
- The reference image is always shown in full and is **never cropped**.
- Automatic landscape, portrait, or square detection.
- **Simple** grid preset at about 30 pixels on the long side.
- **Large** grid preset at about 60 pixels on the long side.
- Custom grid sizes from **4×4 up to 200×200**.
- Reference opacity control and show/hide toggle.
- **W/A/S/D** pans the zoomed canvas view, **Shift + WASD** pans faster, and **R** recenters.
- Mouse-wheel zoom from 50% to 300%, with +/− controls.
- Montserrat interface typography with Arial/Helvetica fallback.
- Pencil, eraser, pixel picker, browser color picker, and quick-color swatches.
- Automatic dominant-color palette extracted locally from the uploaded image.
- **Color-by-Number Assist:** generates a numbered guide using the extracted image palette. Correctly colored cells automatically clear their number.
- Live image representations for Combined RGB, monochrome/grayscale, red, green, and blue channels.
- Separate PNG export for all five representations.
- Canvas-based rendering for smoother 80–120+ pixel matrices.

## Saving and Continuing a Project

Click **Save** in the top bar. The app does two things:

1. Stores the project as the **last saved project in the current browser** using IndexedDB.
2. Downloads a portable `.csec303pixel` project file.

The project file is self-contained and preserves:

- the uploaded reference image itself;
- matrix dimensions and painted pixels;
- current drawing color and tool;
- extracted image palette;
- color-by-number assignments and legend;
- reference opacity and visibility;
- grid visibility; and
- zoom level.

Use **Continue** to restore the last project explicitly saved in the same browser. Use **Open** to select a `.csec303pixel` file, including one saved on another day or another computer.

Keyboard shortcuts:

```text
Ctrl+S   Save project
Ctrl+O   Open project
F1–F10   Select Color-by-Number guide colors 1–10
Esc      Close an open Tools/Outputs drawer
```

> Browser-local saves belong to the same site/origin. When testing locally, continue using the same `http://127.0.0.1:8000` address. The downloaded `.csec303pixel` file is the portable backup.

## Run on localhost

### Windows

Double-click `START_LOCALHOST_WINDOWS.bat`. The launcher always serves the folder it is stored in, disables browser caching, and opens the current build. It prefers:

```text
http://127.0.0.1:8000
```

Or run this command from the project folder:

```bash
py -m http.server 8000
```

If `py` is unavailable, use:

```bash
python -m http.server 8000
```

### macOS / Linux

```bash
./start_localhost.sh
```

Or:

```bash
python3 -m http.server 8000
```

## Digital Image Processing Notes

The monochrome output uses the sRGB / Rec. 709 luminance approximation:

```text
Y = 0.2126R + 0.7152G + 0.0722B
```

The three channel outputs preserve only one component:

```text
Red   = (R, 0, 0)
Green = (0, G, 0)
Blue  = (0, 0, B)
```

The Combined RGB image is reconstructed additively for every painted pixel:

```text
(R, 0, 0) + (0, G, 0) + (0, 0, B) = (R, G, B)
```

Transparent/unpainted cells remain transparent in exported PNGs.

## Performance

The editor surface uses one HTML Canvas instead of one HTML element per pixel. Live RGB/grayscale/channel previews update only the pixel that changed while drawing. This is intended to keep higher-resolution matrices such as 80–120 pixels on the long side practical while retaining a 200×200 maximum.

## Deployment

The application is static and can later be deployed to GitHub Pages, Netlify, Vercel, or Cloudflare Pages without a backend.


## Zoom and pan

- Mouse wheel: zoom from 50% up to 500%
- W / A / S / D: pan the canvas view in all four directions when overflow is available
- Shift + WASD: faster pan
- R: recenter the canvas view


## Admin Mode

Use the **Admin** button in the top bar and enter the instructor access code. Once unlocked, **Tools → Admin Mode → Auto Generate Pixel Art** samples the full uploaded reference image at the current matrix resolution and fills the pixel art automatically. The reference is hidden after generation so the result can be viewed immediately.

Because this project is a static website, the admin code is a convenience lock rather than secure server-side authentication.

- `footer-mark.png` — lower-left footer artwork supplied for the site.


## Final editor features

- Pixel inspector with RGB and grayscale values
- Hold Space to compare against the original reference
- Color-by-Number completion progress
- Undo and Redo (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
- 25-second local recovery autosave and crash recovery prompt
- Student/section/activity metadata and submission-aware filenames
- Export validation for blank/incomplete work
- `?` keyboard shortcut help window
- Digital image information: resolution, pixel count, sampling reduction, RGB bit depth
- Non-destructive Full RGB / 16 / 8 / 4 / 2-color quantization preview


## Learn DIP
The site includes a built-in P01 Chapter 1 Digital Image Processing lesson companion plus the downloadable `resources/CSEC303_P01_How_Images_Become_Data.pdf` resource and selected visual guides from that PDF.


### Older localhost copy

If another program or an older copy of this project is already using port 8000, the launcher automatically selects the next available port (for example 8001) and opens that address. The terminal also prints the exact project folder being served. This prevents an older `python -m http.server 8000` window from silently showing a stale version of the site.
