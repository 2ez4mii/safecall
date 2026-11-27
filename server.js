const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// Active users: socket.id -> { id, username, verifierId, verified, lat, lng, placeLabel, liveSharing, sosActive }
const users = new Map();
const RADIUS_METERS = 2000;

function getDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function broadcastState() {
  const activeUsers = [];
  for (const user of users.values()) {
    if (user.verified && user.lat != null && user.lng != null) {
      activeUsers.push(user);
    }
  }

  for (const [viewerId, viewer] of users.entries()) {
    const zoneMap = new Map();
    const sosAlerts = [];
    const nearbyHelpers = [];
    let nearbyCount = 0;

    for (const other of activeUsers) {
      if (other.id === viewerId) continue;

      const dist =
        viewer.lat != null && viewer.lng != null
          ? getDistanceMeters(viewer.lat, viewer.lng, other.lat, other.lng)
          : null;

      if (dist !== null && dist <= RADIUS_METERS) {
        nearbyCount += 1;

        // Share distance-only helper info (no exact lat/lng) if they enabled Live Location
        if (other.liveSharing || other.sosActive) {
          nearbyHelpers.push({
            id: other.id,
            username: other.username,
            distance: dist,
            sosActive: other.sosActive,
          });
        }
      }

      // Group other users into ~450m anonymous density bubbles
      const cellLat = Math.floor(other.lat / 0.004);
      const cellLng = Math.floor(other.lng / 0.005);
      const key = `${cellLat}_${cellLng}`;

      if (!zoneMap.has(key)) {
        zoneMap.set(key, {
          key,
          lat: (cellLat + 0.5) * 0.004,
          lng: (cellLng + 0.5) * 0.005,
          count: 0,
        });
      }
      zoneMap.get(key).count += 1;

      // Reveal exact coordinates ONLY when SOS is active
      if (other.sosActive) {
        sosAlerts.push({
          id: other.id,
          username: other.username,
          verifierId: other.verifierId,
          lat: other.lat,
          lng: other.lng,
          placeLabel: other.placeLabel || 'Campus Area',
          distance: dist,
        });
      }
    }

    nearbyHelpers.sort((a, b) => a.distance - b.distance);

    io.to(viewerId).emit('state-update', {
      zones: Array.from(zoneMap.values()),
      sosAlerts,
      nearbyHelpers,
      nearbyCount,
      mySosActive: Boolean(viewer.sosActive),
      myLiveSharing: Boolean(viewer.liveSharing),
    });
  }
}

io.on('connection', (socket) => {
  users.set(socket.id, {
    id: socket.id,
    username: '',
    verifierId: '',
    verified: false,
    lat: null,
    lng: null,
    placeLabel: 'Main Campus · Natural Sciences',
    liveSharing: true,
    sosActive: false,
  });

  broadcastState();

  socket.on('verify-user', ({ username, verifierId }) => {
    const user = users.get(socket.id);
    if (!user || !username?.trim() || !verifierId?.trim()) return;

    user.username = username.trim();
    user.verifierId = verifierId.trim();
    user.verified = true;

    socket.emit('verified-ok', {
      username: user.username,
      verifierId: user.verifierId,
    });
    broadcastState();
  });

  socket.on('update-location', ({ latitude, longitude, placeLabel }) => {
    const user = users.get(socket.id);
    if (!user || !user.verified) return;

    user.lat = latitude;
    user.lng = longitude;
    if (placeLabel) user.placeLabel = placeLabel;
    broadcastState();
  });

  socket.on('set-live-sharing', ({ enabled }) => {
    const user = users.get(socket.id);
    if (!user || !user.verified) return;
    user.liveSharing = Boolean(enabled);
    broadcastState();
  });

  socket.on('set-sos', ({ active }) => {
    const user = users.get(socket.id);
    if (!user || !user.verified || user.lat == null) return;

    user.sosActive = Boolean(active);
    console.log(
      `[SOS ${user.sosActive ? 'ACTIVATED' : 'CANCELLED'}] ${user.username} (${user.verifierId}) @ ${user.placeLabel}`
    );
    broadcastState();
  });

  socket.on('disconnect', () => {
    users.delete(socket.id);
    broadcastState();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Student Safety App running on port ${PORT}`);
});