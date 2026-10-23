# SafePath — Active Pedestrian Navigation Prototype
**Google × University of Waterloo Futures Lab Project**

SafePath is an early-stage interactive prototype exploring pedestrian navigation that prioritizes **active, well-lit, and populated streets** rather than strictly minimizing walking distance.

---

## 🚀 Quick Start (Running the Prototype)

SafePath is built with standard **HTML, CSS, and vanilla JavaScript**, with zero external build tools, zero dependencies to install, and no backend or database required.

### Option 1: Direct File Launch
Double-click [`index.html`](index.html) or open it directly in any modern browser (Chrome, Edge, Firefox, Safari).

### Option 2: Local HTTP Server (Optional)
If you prefer running via a local development server:
```bash
# Python 3
python -m http.server 8000

# or Node npx
npx serve .
```
Then visit `http://localhost:8000`.

---

## ⏱️ 2–3 Minute Demo Script (For Instructors & Students)

Follow this 5-step sequence during user testing or instructor presentations:

1. **The Core Problem (30s):**
   - *"Standard navigation apps (like Google Maps or Apple Maps) default to the shortest route. At night around university campuses, this often sends students through unlit park trails, dark residential alleys, or deserted corridors."*
   - *"SafePath asks: What if pedestrian navigation optimized for perceived street activity, storefront presence, and pedestrian vitality?"*

2. **Select Origin & Destination (30s):**
   - Click the top scenario button: **"UW Campus → Uptown Waterloo"**.
   - Show the interactive map centered around the University of Waterloo, Waterloo Park, and King Street.

3. **Compare the Three Route Options (45s):**
   - Click **⚡ Fastest Route (18 min / 1.4 km)**: Point out how it takes the Laurel Creek Trail cutting through Waterloo Park. Note the panel indicators: Low lighting, only 2 open businesses, and low nighttime activity.
   - Click **⚖️ Balanced Route (23 min / 1.8 km)**: Follows Albert and Caroline St with standard residential lighting.
   - Click **✨ Active Streets Route (27 min / 2.2 km)**: Point out the highlighted green path along University Ave Plaza and the King Street transit corridor. Note the 21 open businesses, high municipal lighting along the ION LRT line, and active pedestrian presence.

4. **Demonstrate the Routing Priority Slider (20s):**
   - Slide smoothly from *Fastest* to *Active Streets*.
   - Show how the map and route cards instantly respond to the user's personal trade-off between walking time and street activity.

5. **Engage with Nearby Businesses & Feedback (30s):**
   - Click on mock business pins along the routes (e.g., *Campus Pizza*, *Mel's Diner*, *Sweet Dreams Teashop*, *7-Eleven*). Point out the late-night hours and category tags.
   - Click **"How would you improve this route?"**, check the prompt options (e.g. *Street lighting*, *Open storefronts*), and hit **Submit** to see the research feedback confirmation.

---

## 📋 Features Checklist

| Feature | Implementation Details |
| :--- | :--- |
| **Interactive Map** | Leaflet.js with Esri World Street Map tiles centered on University of Waterloo (no API key required). |
| **Predefined Locations** | University of Waterloo SLC, Waterloo Park (Silver Lake Pavilion), Uptown Waterloo Public Square. |
| **3 Route Options** | Fastest Route (Amber), Balanced Route (Blue), Active Streets Route (Emerald Green) using real Waterloo street coordinates. |
| **Route Comparison Card** | Displays time, distance, open business count, activity badge (Low/Med/High), lighting estimate, and route rationale. |
| **Preference Slider** | Smooth 3-step slider dynamically syncing route selection and map view. |
| **Nearby Businesses** | Real Waterloo hotspots (cafés, diners, 24/7 stores, LRT transit hubs) with custom interactive Leaflet popups. |
| **Lighting Overlay** | Toggleable lighting visualization showing illuminated intersections and commercial corridors. |
| **Feedback Feature** | Modal form with checkbox factors, feedback notes, persona selector, and confirmation screen. |
| **Responsive Design** | Desktop sidebar + mobile drawer layout for presentation on laptops or phones. |
| **Illustrative Demo Disclaimers** | Clearly labeled as mock research data; no false claims of guaranteed safety. |

---

## 🛡️ Research Prototype Disclaimer
*This prototype is created for educational and design research purposes under the Google × University of Waterloo Futures Lab. All street activity, lighting ratings, business hours, and routing metrics are simulated demonstration values. SafePath does not predict real-time safety or guarantee personal security.*
