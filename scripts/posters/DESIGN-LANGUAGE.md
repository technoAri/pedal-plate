# Poster design languages

There are two approved poster styles. Both follow `CLAUDE.md`: the palette, Poppins with Hind Siliguri for Bengali, both phone numbers, the FSSAI number, and the one tagline.

Use them mainly for the **daily "Today's Menu" post**. They also work for announcements.

`scripts/` is in `.vercelignore`, so nothing in this folder is published on pedalplate.in.

## How to render

```bash
cd scripts/posters/menu-classic && node ../shot.js template.html out.png 800 1000     # Classic (4:5)
cd scripts/posters/timeline && python3 nye-timeline.py && node ../shot.js template.html out.png 1080 1350  # Timeline (4:5)
```

- Output is at 2x (1600x2000 / 2160x2700).
- Logo, Poppins and the FSSAI wordmark come from the site (`images/`, `fonts/`). Hind Siliguri is in `fonts/`, and dish photos are in `assets/`.
- Edit the menu, times and prices in the template, then preview it for the owner before posting.

---

## 1. Classic (`menu-classic/`)

The everyday menu card. It's photo-led and bilingual, and the layout is lunch card above dinner card. The example is `menu-classic/example.png` (30 Dec 2026).

- **Canvas:** 800x1000 (4:5), background `#FAF5EA`.
- **Header:**
  - logo and "Pedal **Plate**" at top left
  - tagline at top right, in turmeric
  - The Santa cap (`.cap`) is for Christmas only. Remove it after the season.
- **Title block:**
  - basil day pill, e.g. "WEDNESDAY · 30 DEC"
  - "Today's **Menu**": charcoal plus turmeric, ExtraBold
  - "আজকের মেনু" in basil
  - small leaf accents
- **Lunch card:**
  - pale turmeric tint background
  - basil time pill: "1 – 3 pm LUNCH"
  - round photo with an inset photo
  - non-veg or veg mark, English dish name, then the Bengali name
  - location pin with the English and Bengali address
  - sun motif
- **Dinner card:**
  - charcoal background with a turmeric time pill: "6:30 – 10 pm DINNER"
  - same structure as the lunch card, with a moon and stars
- **Optional strips:**
  - pre-order strip (outlined): Protein Plate, the `/prebook` link
  - campaign box (pale tint with a ribbon), e.g. Christmas on Wheels
  - **turmeric price block**: "₹80 / ₹50" with "ফুল / হাফ প্লেট"
- **Footer:**
  - charcoal, with a **soft uneven wave** on top (`clip-path` S-curve, no stroke)
  - left: "Fresh home-style combos / served on zero-emission wheels" and the FSSAI pill
  - right: "Call / WhatsApp" and both numbers stacked

## 2. Timeline (`timeline/`): new for 2027

A symbol-led design from the New Year's Eve 2026 poster. The day reads top to bottom as a vertical time rail, using icons more than text. The example is `timeline/example.png`.

- **Canvas:** 1080x1350 (4:5), cream `#FBF6EC`.
- **Header:**
  - logo 112 px (regular logo, no cap)
  - "Pedal Plate" 36 px ExtraBold, with "Pedal" `#1B3E1E` and "Plate" `#96601A`
  - tagline 22 px Bold at top right
- **Headline:**
  - Bengali headline at about 72 px, Hind Siliguri Bold, with the key word in turmeric
  - English line at 27 px Bold, with key words in turmeric
  - a **hanging tear-off calendar** at top right, tilted 6°:
    - turmeric header "DEC 2026", 17 px, set below the two black rings
    - big date number
    - weekday, 13 px, spaced out
- **Time rail:**
  - an 8 px vertical line at x = 250, coloured turmeric (day) → charcoal (night) → `#E3AD57` (next day)
  - each stop has:
    - the **time** on the left: 27 px ExtraBold, with the date or "to 5 PM" under it at 20 px Bold `#7A4D15`
    - a **round icon** on the rail
    - **content** on the right
- **Icons:**
  - sun 132 px (turmeric) with a ✓ badge
  - moon and cart 150 px (charcoal) with a ✕ badge
  - fireworks 124 px (`#F3E3C6`)
  - The ✓ badge is turmeric; the ✕ badge is chili.
- **Open stop:**
  - "LUNCH · Court Compound" at 25 px
  - label "LAST DAY AT THESE PRICES": 18 px Bold, letter-spacing .16em, `#7A4D15`
  - **white dish card** with a round photo (112 px), non-veg or veg mark, dish name, and price in turmeric ExtraBold
- **Closed stop:**
  - icon ring and box border in chili
  - charcoal box with "TONIGHT" (30 px) and the location (23 px, `#E3AD57`)
  - solid chili **✕ CLOSED** tag
  - a Bengali line inside, under a thin divider: Hind Siliguri 23 px, `#F3E3C6`
- **Safety row:**
  - "নিরাপদে বর্ষবরণ · Celebrate Safely", with **Bengali and English at the same size and weight** (24 px Bold, `#7A4D15`), in title case
  - then the don't-icons at 74 px each
- **Footer:**
  - the standard charcoal footer with the soft uneven wave (same curve as Classic)
  - line 1: phone icon, both numbers (30 px ExtraBold), and the `www.pedalplate.in` pill (24 px ExtraBold, `#E3AD57`)
  - line 2: "Calls & WhatsApp orders · Instagram icon **@pedalplate.in** · fssai wordmark Reg. No." (18.5 px Regular, handle in Bold)

### Reusing the Timeline for Today's Menu

- Keep the rail, with two stops for a normal day:
  - **1–3 PM** (or the day's lunch time), sun, Court Compound, dish card
  - **6:30–10 PM**, moon and cart, Badamtala, dish card on charcoal
- Use the chili ✕ CLOSED box only when a cart is actually closed.
- The calendar shows the day's date.

## Rules learned while building these (owner feedback)

- **Readability:**
  - nothing under about 16 px at 1080 width
  - labels Bold in `#7A4D15`
  - icons large enough to read on a phone
- **Logo:** keep it large enough that the cycle, pot and lettering are visible (112 px at 1080 wide). Never redraw it.
- **Footer curve:** the soft uneven wave, not a symmetric arch with a turmeric stroke.
- **Calendar:** the rings must never cover the month or year.
- **Colours:**
  - Chili is accent only: closed, ✕ and don'ts.
  - Keep chili away from basil. On Timeline, the closing message is `#7A4D15`, not basil.
- **Copy:**
  - Bengali and its English pair are the same size and weight.
  - Don't add copy the owner hasn't approved.
