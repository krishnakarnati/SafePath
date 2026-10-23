/**
 * SafePath — Pedestrian Navigation Prototype
 * Google × University of Waterloo Futures Lab
 * Tech Stack: HTML, CSS, Vanilla JavaScript & Leaflet.js
 */

(function () {
  'use strict';

  // --- PREDEFINED LOCATIONS DATA ---
  const LOCATIONS = {
    uw_slc: {
      name: "University of Waterloo (Student Life Centre)",
      shortName: "UW SLC",
      coords: [43.4718, -80.5438]
    },
    waterloo_park: {
      name: "Waterloo Park (Silver Lake Pavilion)",
      shortName: "Waterloo Park",
      coords: [43.4646, -80.5280]
    },
    uptown_square: {
      name: "Uptown Waterloo (Public Square)",
      shortName: "Uptown Waterloo",
      coords: [43.4646, -80.5225]
    }
  };

  // --- MOCK BUSINESSES ALONG WATERLOO CORRIDORS ---
  const MOCK_BUSINESSES = [
    {
      id: "biz-1",
      name: "Campus Pizza & Shawarma",
      category: "Restaurant",
      type: "food",
      hours: "Open until 2:00 AM",
      coords: [43.4735, -80.5375],
      note: "High late-night foot traffic from students"
    },
    {
      id: "biz-2",
      name: "Sweet Dreams Teashop",
      category: "Boba & Cafe",
      type: "cafe",
      hours: "Open until 12:00 AM",
      coords: [43.4739, -80.5361],
      note: "Well-lit storefront with outdoor seating"
    },
    {
      id: "biz-3",
      name: "Farah Foods 24/7",
      category: "Convenience Store",
      type: "store",
      hours: "Open 24 Hours",
      coords: [43.4752, -80.5310],
      note: "Bright street-facing facade & illuminated ATM"
    },
    {
      id: "biz-4",
      name: "Starbucks (King & University)",
      category: "Coffeehouse",
      type: "cafe",
      hours: "Open until 10:30 PM",
      coords: [43.4763, -80.5258],
      note: "Active transit hub with regular pedestrian activity"
    },
    {
      id: "biz-5",
      name: "Mel's Diner",
      category: "Diner & Eatery",
      type: "food",
      hours: "Open until 1:00 AM",
      coords: [43.4755, -80.5285],
      note: "Active sidewalk patio and storefront illumination"
    },
    {
      id: "biz-6",
      name: "7-Eleven Convenience & Gas",
      category: "Convenience",
      type: "store",
      hours: "Open 24 Hours",
      coords: [43.4710, -80.5244],
      note: "Continuous nighttime lighting on King Street"
    },
    {
      id: "biz-7",
      name: "Princess Cinema & Cafe",
      category: "Cinema & Cafe",
      type: "cafe",
      hours: "Open until 11:00 PM",
      coords: [43.4670, -80.5233],
      note: "Consistent evening cinema foot traffic"
    },
    {
      id: "biz-8",
      name: "Waterloo Public Square & LRT",
      category: "Transit & Civic Hub",
      type: "transit",
      hours: "Open Transit Area",
      coords: [43.4646, -80.5225],
      note: "High municipal lighting & emergency call stations"
    },
    {
      id: "biz-9",
      name: "Settlers Sports Bar & Grill",
      category: "Restaurant",
      type: "food",
      hours: "Open until 1:00 AM",
      coords: [43.4695, -80.5273],
      note: "Local dining along Albert St"
    },
    {
      id: "biz-10",
      name: "Tim Hortons (Student Life Centre)",
      category: "Cafe & Fast Food",
      type: "cafe",
      hours: "Open until 11:00 PM",
      coords: [43.4715, -80.5432],
      note: "UW Campus interior & plaza hub"
    }
  ];

  // --- ROUTE DEFINITIONS BY PAIR ---
  // Coordinate paths follow actual Waterloo street grids and park trails
  const ROUTE_DATASETS = {
    "uw_slc-uptown_square": [
      {
        id: "fastest",
        name: "Fastest Route",
        tag: "Shortest Walk",
        color: "#e37400",
        badgeClass: "amber",
        timeMinutes: 18,
        distanceKm: 1.4,
        openBusinesses: 2,
        activityLevel: "Low",
        activityClass: "activity-low",
        lightingLevel: "Low (Intermittent park trail luminaires)",
        lightingRating: "★☆☆☆☆",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4705, -80.5427],
          [43.4682, -80.5408],
          [43.4665, -80.5385],
          [43.4649, -80.5350],
          [43.4640, -80.5312],
          [43.4635, -80.5270],
          [43.4640, -80.5245],
          [43.4646, -80.5225]
        ],
        summary: "Cuts directly through Waterloo Park & Laurel Creek Trail.",
        recommendationReason: "Shortest direct path for pure speed. Note: Waterloo Park paths have low illumination after dark and fewer pedestrians.",
        lightingPoints: [
          [43.4640, -80.5245]
        ]
      },
      {
        id: "balanced",
        name: "Balanced Route",
        tag: "Moderate Walk",
        color: "#1967d2",
        badgeClass: "blue",
        timeMinutes: 23,
        distanceKm: 1.8,
        openBusinesses: 9,
        activityLevel: "Medium",
        activityClass: "activity-med",
        lightingLevel: "Moderate (Standard residential streetlights)",
        lightingRating: "★★★☆☆",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4729, -80.5401],
          [43.4742, -80.5352],
          [43.4754, -80.5303],
          [43.4726, -80.5288],
          [43.4695, -80.5273],
          [43.4668, -80.5258],
          [43.4655, -80.5242],
          [43.4646, -80.5225]
        ],
        summary: "Follows Albert St & Caroline St with neighborhood activity.",
        recommendationReason: "Balanced compromise between travel time and street familiarity. Moderate lighting with occasional local restaurants along Albert.",
        lightingPoints: [
          [43.4742, -80.5352],
          [43.4726, -80.5288],
          [43.4695, -80.5273]
        ]
      },
      {
        id: "active",
        name: "Active Streets Route",
        tag: "Most Recommended",
        color: "#0d904f",
        badgeClass: "green",
        timeMinutes: 27,
        distanceKm: 2.2,
        openBusinesses: 21,
        activityLevel: "High",
        activityClass: "activity-high",
        lightingLevel: "High (Bright commercial corridor & ION transit)",
        lightingRating: "★★★★★",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4730, -80.5401],
          [43.4739, -80.5361],
          [43.4754, -80.5303],
          [43.4764, -80.5262],
          [43.4738, -80.5255],
          [43.4716, -80.5247],
          [43.4688, -80.5238],
          [43.4665, -80.5231],
          [43.4646, -80.5225]
        ],
        summary: "Prioritizes University Ave Plaza and King Street corridor.",
        recommendationReason: "Recommended for evening walks. Follows vibrant commercial storefronts, continuous sidewalks, ION LRT transit stops, and well-lit intersections.",
        lightingPoints: [
          [43.4739, -80.5361],
          [43.4764, -80.5262],
          [43.4716, -80.5247],
          [43.4688, -80.5238],
          [43.4646, -80.5225]
        ]
      }
    ],

    "uw_slc-waterloo_park": [
      {
        id: "fastest",
        name: "Fastest Route",
        tag: "Shortest Walk",
        color: "#e37400",
        badgeClass: "amber",
        timeMinutes: 10,
        distanceKm: 0.8,
        openBusinesses: 1,
        activityLevel: "Low",
        activityClass: "activity-low",
        lightingLevel: "Low (Park paths with limited lighting)",
        lightingRating: "★☆☆☆☆",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4695, -80.5412],
          [43.4670, -80.5370],
          [43.4646, -80.5280]
        ],
        summary: "Direct path across Seagram Dr into the central park.",
        recommendationReason: "Shortest route directly through Waterloo Park. Very scenic during daytime; darker at night.",
        lightingPoints: []
      },
      {
        id: "balanced",
        name: "Balanced Route",
        tag: "Moderate Walk",
        color: "#1967d2",
        badgeClass: "blue",
        timeMinutes: 14,
        distanceKm: 1.1,
        openBusinesses: 5,
        activityLevel: "Medium",
        activityClass: "activity-med",
        lightingLevel: "Medium (University Ave lit sidewalk)",
        lightingRating: "★★★☆☆",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4730, -80.5401],
          [43.4739, -80.5361],
          [43.4690, -80.5340],
          [43.4646, -80.5280]
        ],
        summary: "Walks along University Ave before entering park pavilion.",
        recommendationReason: "Keeps you along lit perimeter sidewalks before entering the park pavilion area.",
        lightingPoints: [[43.4739, -80.5361]]
      },
      {
        id: "active",
        name: "Active Streets Route",
        tag: "Most Recommended",
        color: "#0d904f",
        badgeClass: "green",
        timeMinutes: 17,
        distanceKm: 1.4,
        openBusinesses: 12,
        activityLevel: "High",
        activityClass: "activity-high",
        lightingLevel: "High (Commercial Plaza & transit approach)",
        lightingRating: "★★★★★",
        pathCoordinates: [
          [43.4718, -80.5438],
          [43.4730, -80.5401],
          [43.4739, -80.5361],
          [43.4754, -80.5303],
          [43.4700, -80.5290],
          [43.4646, -80.5280]
        ],
        summary: "Maximizes walking through University Plaza & Albert St.",
        recommendationReason: "Stays within vibrant commercial clusters with eateries open late, entering the pavilion via illuminated Albert entrance.",
        lightingPoints: [[43.4739, -80.5361], [43.4754, -80.5303]]
      }
    ],

    "waterloo_park-uptown_square": [
      {
        id: "fastest",
        name: "Fastest Route",
        tag: "Shortest Walk",
        color: "#e37400",
        badgeClass: "amber",
        timeMinutes: 8,
        distanceKm: 0.6,
        openBusinesses: 3,
        activityLevel: "Low",
        activityClass: "activity-low",
        lightingLevel: "Low (Park exit trail)",
        lightingRating: "★★☆☆☆",
        pathCoordinates: [
          [43.4646, -80.5280],
          [43.4638, -80.5255],
          [43.4646, -80.5225]
        ],
        summary: "Direct stroll exiting park towards Public Square.",
        recommendationReason: "Very quick connecting walk between the lake and the Uptown center.",
        lightingPoints: []
      },
      {
        id: "balanced",
        name: "Balanced Route",
        tag: "Moderate Walk",
        color: "#1967d2",
        badgeClass: "blue",
        timeMinutes: 11,
        distanceKm: 0.8,
        openBusinesses: 8,
        activityLevel: "Medium",
        activityClass: "activity-med",
        lightingLevel: "Medium (Father David Bauer Dr)",
        lightingRating: "★★★☆☆",
        pathCoordinates: [
          [43.4646, -80.5280],
          [43.4655, -80.5265],
          [43.4655, -80.5242],
          [43.4646, -80.5225]
        ],
        summary: "Walks past the Clay & Glass Gallery and Caroline St.",
        recommendationReason: "Paved sidewalks with steady vehicular flow and civic lighting.",
        lightingPoints: [[43.4655, -80.5242]]
      },
      {
        id: "active",
        name: "Active Streets Route",
        tag: "Most Recommended",
        color: "#0d904f",
        badgeClass: "green",
        timeMinutes: 14,
        distanceKm: 1.0,
        openBusinesses: 15,
        activityLevel: "High",
        activityClass: "activity-high",
        lightingLevel: "High (King Street S & Uptown Plaza)",
        lightingRating: "★★★★★",
        pathCoordinates: [
          [43.4646, -80.5280],
          [43.4665, -80.5263],
          [43.4670, -80.5233],
          [43.4646, -80.5225]
        ],
        summary: "Loops onto King Street South past Princess Cinema.",
        recommendationReason: "Takes you directly onto Uptown King Street with cafes, restaurants, and pedestrian vitality.",
        lightingPoints: [[43.4670, -80.5233], [43.4646, -80.5225]]
      }
    ]
  };

  // --- STATE ---
  let map = null;
  let activeStartKey = "uw_slc";
  let activeDestKey = "uptown_square";
  let selectedRouteIndex = 2; // Default to Active Streets (index 2)
  let currentRoutes = [];

  // Leaflet Layer Groups
  let routesLayerGroup = null;
  let markersLayerGroup = null;
  let businessesLayerGroup = null;
  let lightingLayerGroup = null;

  // DOM Elements
  const startSelect = document.getElementById("startLocation");
  const destSelect = document.getElementById("destLocation");
  const swapBtn = document.getElementById("swapLocationsBtn");
  const preferenceSlider = document.getElementById("preferenceSlider");
  const sliderValueText = document.getElementById("sliderValueText");
  const sliderDescription = document.getElementById("sliderDescription");
  const routeCardsContainer = document.getElementById("routeCardsContainer");
  const routeDetailCard = document.getElementById("routeDetailCard");
  const routeCountLabel = document.getElementById("routeCountLabel");
  const toggleBusinesses = document.getElementById("toggleBusinesses");
  const toggleLighting = document.getElementById("toggleLighting");
  const recenterBtn = document.getElementById("recenterBtn");
  const feedbackModal = document.getElementById("feedbackModal");
  const openFeedbackModalBtn = document.getElementById("openFeedbackModalBtn");
  const feedbackBtnTop = document.getElementById("feedbackBtnTop");
  const closeModalBtn = document.getElementById("closeModalBtn");
  const cancelModalBtn = document.getElementById("cancelModalBtn");
  const feedbackForm = document.getElementById("feedbackForm");
  const feedbackSuccessState = document.getElementById("feedbackSuccessState");
  const dismissSuccessBtn = document.getElementById("dismissSuccessBtn");
  const feedbackRouteNameInput = document.getElementById("feedbackRouteName");
  const customLocAlert = document.getElementById("customLocAlert");
  const toastContainer = document.getElementById("toastContainer");

  // --- INIT APPLICATION ---
  function init() {
    initMap();
    setupEventListeners();
    loadRouteScenario(activeStartKey, activeDestKey);
  }

  // --- MAP INITIALIZATION ---
  function initMap() {
    // Centered around Waterloo core (UW to Uptown)
    const centerWaterloo = [43.4682, -80.5330];

    map = L.map("map", {
      zoomControl: true,
      attributionControl: true
    }).setView(centerWaterloo, 14);

    // Esri World Street Map tile layer
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom',
      maxZoom: 19
    }).addTo(map);

    // Initialize feature groups
    lightingLayerGroup = L.layerGroup().addTo(map);
    routesLayerGroup = L.layerGroup().addTo(map);
    businessesLayerGroup = L.layerGroup().addTo(map);
    markersLayerGroup = L.layerGroup().addTo(map);

    // Render mock businesses on map
    renderBusinessMarkers();
  }

  // --- BUSINESS MARKERS ---
  function renderBusinessMarkers() {
    businessesLayerGroup.clearLayers();

    MOCK_BUSINESSES.forEach((biz) => {
      // Custom SVG icon badge based on type
      let iconColor = "#1a73e8";
      let iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/><line x1="6" y1="1" x2="6" y2="4"/><line x1="10" y1="1" x2="10" y2="4"/><line x1="14" y1="1" x2="14" y2="4"/></svg>`;

      if (biz.type === "food") {
        iconColor = "#e37400";
        iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/></svg>`;
      } else if (biz.type === "store") {
        iconColor = "#0d904f";
        iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>`;
      } else if (biz.type === "transit") {
        iconColor = "#7b1fa2";
        iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="15.5" r="1.5"/><circle cx="15.5" cy="15.5" r="1.5"/><line x1="9" y1="3" x2="15" y2="3"/></svg>`;
      }

      const customIcon = L.divIcon({
        className: "custom-div-icon",
        html: `
          <div class="custom-pin pin-biz" style="border-color:${iconColor}; color:${iconColor}; width:28px; height:28px; background:white;">
            ${iconSvg}
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
        popupAnchor: [0, -14]
      });

      const popupContent = `
        <div class="biz-popup-card">
          <div class="biz-popup-header">
            <span class="biz-category-badge" style="color:${iconColor}; background:${iconColor}18;">${biz.category}</span>
          </div>
          <h5>${biz.name}</h5>
          <div class="biz-hours-row late">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span>${biz.hours}</span>
          </div>
          <div class="biz-note">
            ${biz.note}
          </div>
        </div>
      `;

      const marker = L.marker(biz.coords, { icon: customIcon });
      marker.bindPopup(popupContent, {
        className: "custom-leaflet-popup",
        closeButton: false
      });

      businessesLayerGroup.addLayer(marker);
    });
  }

  // --- LIGHTING CORRIDOR GLOW LAYER ---
  function renderLightingLayer(routes, activeIndex) {
    lightingLayerGroup.clearLayers();
    if (!toggleLighting.checked) return;

    const currentRoute = routes[activeIndex];
    if (!currentRoute || !currentRoute.lightingPoints) return;

    // Render soft glowing circles representing well-lit nodes/intersections
    currentRoute.lightingPoints.forEach((pt) => {
      const circle = L.circle(pt, {
        radius: 120,
        color: "#fbc02d",
        fillColor: "#fff176",
        fillOpacity: 0.28,
        weight: 1.5,
        interactive: false
      });
      lightingLayerGroup.addLayer(circle);
    });
  }

  // --- SCENARIO & ROUTE LOADING ---
  function loadRouteScenario(startKey, destKey) {
    activeStartKey = startKey;
    activeDestKey = destKey;

    let key = `${startKey}-${destKey}`;
    let isReversed = false;

    // Check if we have exact pair or reversed
    if (!ROUTE_DATASETS[key]) {
      const reverseKey = `${destKey}-${startKey}`;
      if (ROUTE_DATASETS[reverseKey]) {
        key = reverseKey;
        isReversed = true;
      } else {
        // Fallback default demo scenario
        key = "uw_slc-uptown_square";
        customLocAlert.style.display = "block";
      }
    } else {
      customLocAlert.style.display = "none";
    }

    const baseRoutes = ROUTE_DATASETS[key] || ROUTE_DATASETS["uw_slc-uptown_square"];

    // Clone and adjust if reversed
    currentRoutes = baseRoutes.map((route) => {
      let coords = isReversed ? [...route.pathCoordinates].reverse() : route.pathCoordinates;
      return {
        ...route,
        pathCoordinates: coords
      };
    });

    routeCountLabel.textContent = `${currentRoutes.length} options`;

    // Render UI & Map
    renderRouteCards();
    selectRoute(selectedRouteIndex);
  }

  // --- ROUTE CARDS IN SIDEBAR ---
  function renderRouteCards() {
    routeCardsContainer.innerHTML = "";

    currentRoutes.forEach((route, index) => {
      const card = document.createElement("div");
      card.className = `route-card ${index === selectedRouteIndex ? "selected" : ""}`;
      card.setAttribute("data-index", index);

      let badgeHtml = "";
      if (route.id === "active") {
        badgeHtml = `<span class="rec-badge green">✨ SafePath Pick</span>`;
      } else if (route.id === "fastest") {
        badgeHtml = `<span class="rec-badge amber">⚡ Fastest</span>`;
      } else {
        badgeHtml = `<span class="rec-badge blue">⚖️ Balanced</span>`;
      }

      card.innerHTML = `
        <div class="route-card-header">
          <div class="route-title-line">
            <span class="route-color-pill" style="background-color: ${route.color}"></span>
            <span class="route-name">${route.name}</span>
          </div>
          ${badgeHtml}
        </div>
        <div class="route-metrics-row">
          <span class="metric-time">${route.timeMinutes} min</span>
          <span class="metric-dist">${route.distanceKm} km</span>
          <span class="metric-activity-pill ${route.activityClass}">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10"/></svg>
            ${route.activityLevel} Activity
          </span>
        </div>
        <div class="route-summary-text">
          ${route.summary}
        </div>
      `;

      card.addEventListener("click", () => {
        selectRoute(index);
      });

      routeCardsContainer.appendChild(card);
    });
  }

  // --- SELECT A ROUTE ---
  function selectRoute(index) {
    if (index < 0 || index >= currentRoutes.length) return;
    selectedRouteIndex = index;

    // Sync preference slider position
    preferenceSlider.value = index;
    updateSliderLabel(index);

    // Update active class on cards
    const cards = routeCardsContainer.querySelectorAll(".route-card");
    cards.forEach((card, i) => {
      card.classList.toggle("selected", i === index);
    });

    const route = currentRoutes[index];

    // Render detailed comparison card
    renderRouteDetailCard(route);

    // Update feedback route name field
    feedbackRouteNameInput.value = `${route.name} (${route.timeMinutes} min • ${route.activityLevel} Activity)`;

    // Draw polylines and markers on the map
    drawMapRoutes();

    // Update lighting glow
    renderLightingLayer(currentRoutes, selectedRouteIndex);
  }

  // --- DRAW ROUTES & PINS ON LEAFLET ---
  function drawMapRoutes() {
    routesLayerGroup.clearLayers();
    markersLayerGroup.clearLayers();

    if (!currentRoutes || currentRoutes.length === 0) return;

    let selectedPolyline = null;
    let allCoordinates = [];

    // Draw unselected routes first in background
    currentRoutes.forEach((route, idx) => {
      const isSelected = idx === selectedRouteIndex;
      allCoordinates.push(...route.pathCoordinates);

      const polyline = L.polyline(route.pathCoordinates, {
        color: route.color,
        weight: isSelected ? 7 : 4,
        opacity: isSelected ? 0.95 : 0.45,
        lineCap: "round",
        lineJoin: "round",
        dashArray: isSelected ? null : (route.id === "fastest" ? "6, 8" : null)
      });

      // Interactive hover & click on map lines
      polyline.on("mouseover", function () {
        if (!isSelected) {
          this.setStyle({ weight: 6, opacity: 0.8 });
        }
      });
      polyline.on("mouseout", function () {
        if (!isSelected) {
          this.setStyle({ weight: 4, opacity: 0.45 });
        }
      });
      polyline.on("click", function () {
        selectRoute(idx);
      });

      routesLayerGroup.addLayer(polyline);

      if (isSelected) {
        selectedPolyline = polyline;
      }
    });

    // Bring selected polyline to front
    if (selectedPolyline) {
      selectedPolyline.bringToFront();
    }

    // Add Start and End Pins based on the selected route coordinates
    const selectedCoords = currentRoutes[selectedRouteIndex].pathCoordinates;
    const startCoord = selectedCoords[0];
    const endCoord = selectedCoords[selectedCoords.length - 1];

    // Start Pin Icon
    const startIcon = L.divIcon({
      className: "custom-div-icon",
      html: `
        <div class="custom-pin pin-start" style="width:32px; height:32px;" title="Starting Point">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><circle cx="12" cy="12" r="3"/></svg>
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    });

    // End Pin Icon
    const endIcon = L.divIcon({
      className: "custom-div-icon",
      html: `
        <div class="custom-pin pin-end" style="width:32px; height:32px;" title="Destination">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 30]
    });

    const startMarker = L.marker(startCoord, { icon: startIcon }).bindPopup(`
      <strong>Starting Point</strong><br>${startSelect.options[startSelect.selectedIndex].text}
    `);
    const endMarker = L.marker(endCoord, { icon: endIcon }).bindPopup(`
      <strong>Destination</strong><br>${destSelect.options[destSelect.selectedIndex].text}
    `);

    markersLayerGroup.addLayer(startMarker);
    markersLayerGroup.addLayer(endMarker);

    // Smoothly fit bounds to active route
    if (selectedPolyline) {
      map.fitBounds(selectedPolyline.getBounds(), {
        padding: [45, 45],
        maxZoom: 16
      });
    }
  }

  // --- DETAILED COMPARISON PANEL ---
  function renderRouteDetailCard(route) {
    routeDetailCard.innerHTML = `
      <div class="detail-header">
        <h4>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          Why choose this route?
        </h4>
        <p>${route.recommendationReason}</p>
      </div>

      <div class="factors-grid">
        <div class="factor-box">
          <div class="factor-title">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            Walk Time & Dist
          </div>
          <div class="factor-val">${route.timeMinutes} min</div>
          <div class="factor-sub">${route.distanceKm} km • ~${Math.round(route.distanceKm * 1350)} steps</div>
        </div>

        <div class="factor-box">
          <div class="factor-title">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
            Street Activity
          </div>
          <div class="factor-val">${route.activityLevel}</div>
          <div class="factor-sub">Pedestrians & open eyes</div>
        </div>

        <div class="factor-box">
          <div class="factor-title">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
            Open Businesses
          </div>
          <div class="factor-val">${route.openBusinesses} Open</div>
          <div class="factor-sub">Cafes, diners, stores</div>
        </div>

        <div class="factor-box">
          <div class="factor-title">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/></svg>
            Lighting Est.
          </div>
          <div class="factor-val">${route.lightingRating}</div>
          <div class="factor-sub">${route.lightingLevel.split("(")[0]}</div>
        </div>
      </div>
    `;
  }

  // --- PREFERENCE SLIDER BEHAVIOR ---
  function updateSliderLabel(val) {
    const v = parseInt(val, 10);
    if (v === 0) {
      sliderValueText.textContent = "Fastest Arrival";
      sliderValueText.style.background = "#fef7e0";
      sliderValueText.style.color = "#e37400";
      sliderValueText.style.borderColor = "#fce8b2";
      sliderDescription.textContent = "Prioritizes minimum walking time, taking direct shortcuts through park paths and quieter streets.";
    } else if (v === 1) {
      sliderValueText.textContent = "Balanced";
      sliderValueText.style.background = "#e8f0fe";
      sliderValueText.style.color = "#1967d2";
      sliderValueText.style.borderColor = "#aecbfa";
      sliderDescription.textContent = "A steady balance of reasonable travel time and moderate street lighting with neighborhood traffic.";
    } else {
      sliderValueText.textContent = "Active Streets";
      sliderValueText.style.background = "#e6f4ea";
      sliderValueText.style.color = "#0d904f";
      sliderValueText.style.borderColor = "#a8dab5";
      sliderDescription.textContent = "Prioritizes main roads, open late-night businesses, well-lit sidewalks, and active pedestrian presence.";
    }
  }

  // --- EVENT LISTENERS ---
  function setupEventListeners() {
    // Preference Slider Change
    preferenceSlider.addEventListener("input", (e) => {
      const idx = parseInt(e.target.value, 10);
      selectRoute(idx);
    });

    // Start & Destination Selects
    startSelect.addEventListener("change", handleLocationChange);
    destSelect.addEventListener("change", handleLocationChange);

    // Swap Locations
    swapBtn.addEventListener("click", () => {
      const temp = startSelect.value;
      startSelect.value = destSelect.value;
      destSelect.value = temp;
      handleLocationChange();
      showToast("Reversed start & destination points.");
    });

    // Layer Toggles
    toggleBusinesses.addEventListener("change", (e) => {
      if (e.target.checked) {
        map.addLayer(businessesLayerGroup);
        showToast("Open business markers visible");
      } else {
        map.removeLayer(businessesLayerGroup);
        showToast("Business markers hidden");
      }
    });

    toggleLighting.addEventListener("change", () => {
      renderLightingLayer(currentRoutes, selectedRouteIndex);
    });

    // Recenter Button
    recenterBtn.addEventListener("click", () => {
      if (currentRoutes[selectedRouteIndex]) {
        const polyline = L.polyline(currentRoutes[selectedRouteIndex].pathCoordinates);
        map.fitBounds(polyline.getBounds(), { padding: [50, 50] });
      }
    });

    // Header Quick Demo Scenarios
    const demoChips = document.querySelectorAll(".chip-btn");
    demoChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        demoChips.forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");

        const scenario = chip.getAttribute("data-demo");
        if (scenario === "uw-uptown") {
          startSelect.value = "uw_slc";
          destSelect.value = "uptown_square";
        } else if (scenario === "uw-park") {
          startSelect.value = "uw_slc";
          destSelect.value = "waterloo_park";
        } else if (scenario === "park-uptown") {
          startSelect.value = "waterloo_park";
          destSelect.value = "uptown_square";
        }
        handleLocationChange();
      });
    });

    // Mobile Sidebar Toggle
    const toggleSidebarBtn = document.getElementById("toggleSidebarBtn");
    const sidebar = document.getElementById("sidebar");
    if (toggleSidebarBtn) {
      toggleSidebarBtn.addEventListener("click", () => {
        sidebar.classList.toggle("collapsed");
      });
    }

    // Feedback Modal Handlers
    openFeedbackModalBtn.addEventListener("click", openModal);
    feedbackBtnTop.addEventListener("click", openModal);
    closeModalBtn.addEventListener("click", closeModal);
    cancelModalBtn.addEventListener("click", closeModal);

    feedbackModal.addEventListener("click", (e) => {
      if (e.target === feedbackModal) {
        closeModal();
      }
    });

    // Feedback Form Submission
    feedbackForm.addEventListener("submit", (e) => {
      e.preventDefault();

      const notes = document.getElementById("feedbackNotes").value.trim();
      const role = document.getElementById("feedbackRole").value;
      const checkedAspects = Array.from(document.querySelectorAll('input[name="aspect"]:checked')).map(
        (cb) => cb.value
      );

      // Save locally to simulate persistence for testing
      const feedbackPayload = {
        route: feedbackRouteNameInput.value,
        aspects: checkedAspects,
        notes: notes || "No specific comment provided",
        role: role,
        timestamp: new Date().toISOString()
      };

      try {
        const stored = JSON.parse(localStorage.getItem("safepath_feedback") || "[]");
        stored.push(feedbackPayload);
        localStorage.setItem("safepath_feedback", JSON.stringify(stored));
      } catch (err) {
        // Fallback gracefully
      }

      // Transition to success state inside modal
      feedbackForm.style.display = "none";
      feedbackSuccessState.style.display = "flex";
      showToast("Feedback submitted! Thank you for supporting the Futures Lab.", "toast-success");
    });

    dismissSuccessBtn.addEventListener("click", () => {
      closeModal();
      // Reset form for next feedback
      setTimeout(() => {
        feedbackForm.reset();
        feedbackForm.style.display = "flex";
        feedbackSuccessState.style.display = "none";
      }, 300);
    });
  }

  // --- LOCATION CHANGE HANDLER ---
  function handleLocationChange() {
    let sVal = startSelect.value;
    let dVal = destSelect.value;

    if (sVal === dVal) {
      // Prevent identical start and destination
      if (sVal === "uw_slc") {
        destSelect.value = "uptown_square";
        dVal = "uptown_square";
      } else {
        destSelect.value = "uw_slc";
        dVal = "uw_slc";
      }
      showToast("Updated destination to avoid identical origin/destination.");
    }

    loadRouteScenario(sVal, dVal);
  }

  // --- MODAL UTILS ---
  function openModal() {
    feedbackModal.style.display = "flex";
  }

  function closeModal() {
    feedbackModal.style.display = "none";
  }

  // --- TOAST NOTIFICATIONS ---
  function showToast(message, extraClass = "") {
    const toast = document.createElement("div");
    toast.className = `toast ${extraClass}`;
    toast.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      <span>${message}</span>
    `;
    toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(10px)";
      toast.style.transition = "all 0.25s ease";
      setTimeout(() => {
        toast.remove();
      }, 250);
    }, 3200);
  }

  // Launch when DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
