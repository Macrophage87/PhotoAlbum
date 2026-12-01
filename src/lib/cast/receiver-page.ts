/**
 * The page a television opens when the phone app casts a slideshow to it.
 *
 * Google's built-in player shows a picture or plays a song, never both, so the album brings a page of its own. It
 * shows the photograph or plays the clip it is told to, with its caption, a small map of where it was taken and a
 * title card when the day changes, and plays music underneath. It holds nothing of the album's: every picture,
 * clip and song is an address a phone hands it, signed by the album for a few hours (see `lib/cast/link`). It will
 * only fetch such an address from this album, whoever is talking to it, because anything on the same Wi-Fi can
 * talk to a television.
 *
 * Messages arrive on the album's own channel (`CAST_NAMESPACE`) as JSON. Everything but `type` and `url` is optional,
 * so an older app's shorter messages still work, and a phone ignores what it does not know, so an older app still
 * works with this page. This page goes out with the website and so reaches televisions before a new app reaches
 * phones: it must keep working with the messages of the app now in the shops.
 *
 * From a phone (any of them may carry `seq`, a number the phone puts on what it asks, which comes back in the answer):
 *   { type: "photo", url, id, title, day, place, people: [name], lat, lng, card, show, thumb, next, video, seconds }
 *       show this picture. `card` is the day to announce first, sent when the day changes; `next` is the picture
 *       likely to follow, fetched ahead so the change is quick; `video` is the clip to play, `url` being its still;
 *       `seconds` is how long the picture will stay, which sets how slowly it drifts. The photo already up, asked for
 *       again, stays as it is (no fade, no clip started over) and is answered at once.
 *   { type: "playing", on, seconds, from }      a phone says it is (or has stopped) moving the slideshow on by itself
 *   { type: "hello" }                           a phone that has just connected asks what is going on
 *   { type: "music", songs: [url], shuffle?, start?, keep? }   play these, round and round, from `start`; none stops
 *       the music. `keep` is the same songs with fresh addresses: the one playing is not started over.
 *   { type: "musicPause" } / { type: "musicPlay" } / { type: "musicNext" }
 *   { type: "volume", level }                   0 to 1, for the music only
 *   { type: "map", data, title, lat, lng, zoom, box }   fill the screen with a map: `data` is its signed address (see
 *       `lib/cast/map`), drawn on the same tiles as the small map; `box` [west, south, east, north] is what the phone
 *       shows, `lat`/`lng`/`zoom` its centre and zoom (256-pixel tiles). Answered with a state. A photo asked for puts
 *       the map away. A slideshow some phone was moving on stops (its phone is told `playing: false`), so its next
 *       photo does not take the map straight off again.
 *   { type: "mapView", lat, lng, zoom, box }    the phone's map moved: follow it. Sent a few times a second, unanswered.
 *   { type: "mapOff" }                          back to the photos
 *
 * To every phone connected (each carries `n`, a number that goes up with every message, so no two answers are ever
 * alike, and `seq`, the last number a phone put on what it asked, or null):
 *   { type: "state", id, title, day, place, thumb, url, show, playing, driver, seconds, phones, shown, failed, away, can, map, mapSeq }
 *       whenever any of it changes, and in answer to every photo, playing and hello, so several phones can hold the
 *       remote at once and each shows what is really on the screen; `phones` is how many are connected, so one that
 *       leaves knows whether to end the show or leave it to the others. `id` is the slide asked for; `shown` is the
 *       one whose picture is actually on the screen, and `failed` the one whose picture would not come, so a phone
 *       never says a photo is showing when it is not. `away` is true while the television is in standby or showing
 *       another input. `can` lists what this page does that the first app did not know of ("map"); `map` is "off",
 *       "loading", "on" or "failed" for the full-screen map, and `mapSeq` the `seq` the phone that asked for that map
 *       put on its question (each phone counts its own, so `seq` alone may be another phone's). The phone moving the slideshow on (`driver`) keeps it for a minute after its connection drops,
 *       so a Wi-Fi blink does not stop the show.
 *   { type: "music", index, playing, count }    whenever the music changes, and in answer to every music message
 *   { type: "clipEnded", id }                   a clip has played to its end, or would not play
 *   { type: "stale", what: "photo", id }        that photo's address has run out: send it again with a fresh one
 *   { type: "stale", what: "music", index }     the songs' addresses ran out (or none would play): the music has
 *       stopped, rather than ask the album again and again; send the list again with fresh addresses
 *   { type: "stale", what: "map" }              the map's address has run out: send the map again with a fresh one
 *
 * Until the first picture is up, the waiting screen says in words how far things have got, so somebody looking at
 * the television can tell a phone that has not connected from a picture that would not come; after that, trouble is
 * said in a note across the top of the picture. The page closes itself after ten minutes with no phone connected,
 * five minutes in standby or on another input, or two hours with nothing asked of it and nothing playing by itself.
 */
export const CAST_NAMESPACE = "urn:x-cast:com.cieply.album";

/** The only addresses the page will fetch: a slide's signed picture or clip, or a signed song, on this album. */
export const CAST_ADDRESS = /^\/api\/(?:photos\/[A-Za-z0-9_-]+\/(?:preview|video)|music\/[A-Za-z0-9_-]+)\?[A-Za-z0-9_=&.%-]+$/;

/** A slide's small picture, which the page never fetches but passes from one phone to the others. */
export const CAST_THUMB = /^\/api\/photos\/[A-Za-z0-9_-]+\/thumb\?v=\d+$/;

/** A map's signed data (see `lib/cast/map`), the only other thing the page fetches from the album. */
export const CAST_MAP_DATA = /^\/api\/cast\/map\?[A-Za-z0-9_=&.%-]+$/;

const DEFAULT_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

const SCRIPT = String.raw`
(function () {
  var NS = "__NS__";
  var OK = __OK__;
  var THUMB = __THUMB__;
  var TILES = "__TILES__";
  var $ = function (id) { return document.getElementById(id); };
  var layers = [$("a"), $("b")];
  var top = 0;
  var clip = $("clip");
  var caption = $("caption"), capTitle = $("cap-title"), capWhere = $("cap-where"), capWho = $("cap-who");
  var card = $("card"), cardDay = $("card-day"), cardShow = $("card-show");
  var map = $("map"), mapTiles = $("map-tiles");
  var idle = $("idle");
  var toast = $("toast");
  var audio = $("music");
  var songs = [];
  var at = 0;
  var context = cast.framework.CastReceiverContext.getInstance();
  var state = { id: null, title: "", day: "", place: "", thumb: "", url: "", show: "", playing: false, driver: null, seconds: 10, shown: null, failed: null };
  var status = $("status");
  function note(words) { status.textContent = words; }
  var driverSender = null;
  var turn = 0;
  // The newest request whose picture is on the screen: one that arrives late is still shown if nothing newer has.
  var landed = 0;
  var shownVideo = "";
  var pans = 0;
  var lastCard = "";
  var musicHeld = false;
  // Every message to the phones carries a number that only goes up, so a phone can always tell this answer from the
  // last one, even when nothing else in it changed; and the number the phone put on what it last asked (seq).
  var told = 0;
  var asked = null;
  // Songs that would not play in a row. After one full round of them the music stops rather than spin.
  var misses = 0;
  // The television is in standby, or showing another input: nothing here can be seen.
  var away = false;

  function good(url) { return typeof url === "string" && OK.test(url); }

  // When a signed address stops working, read from the address itself (its cast=<when>.<signature>).
  function expired(url) {
    var m = /[?&]cast=(\d+)\./.exec(url || "");
    return Boolean(m) && Number(m[1]) < Date.now();
  }

  // How many real pixels across this television draws the page with. One that draws well past 1080p asks the album
  // for its 4K copy of each photograph; any other is given the medium copy, which is all it could show.
  var across = Math.round(Math.max(window.innerWidth || 0, (window.screen && window.screen.width) || 0) * (window.devicePixelRatio || 1));
  var down = Math.round(Math.max(window.innerHeight || 0, (window.screen && window.screen.height) || 0) * (window.devicePixelRatio || 1));
  var sharp = across > 2000 ? "&w=3840" : "";
  function picture(url) { return /\/preview\?/.test(url) ? url + sharp : url; }
  $("screen").textContent = across && down ? across + " × " + down : "";
  function text(x, most) { return typeof x === "string" ? x.slice(0, most || 200) : ""; }
  function say(message) { try { context.sendCustomMessage(NS, undefined, message); } catch (e) {} }

  function tell() {
    say({ type: "music", index: songs.length ? at : -1, playing: songs.length > 0 && !audio.paused, count: songs.length, n: ++told, seq: asked });
  }
  function tellState() {
    say({ type: "state", id: state.id, title: state.title, day: state.day, place: state.place, thumb: state.thumb, url: state.url, show: state.show, playing: state.playing, driver: state.driver, seconds: state.seconds, phones: context.getSenders().length, shown: state.shown, failed: state.failed, away: away, can: ["map"], map: atlas.failed ? "failed" : !atlas.on ? "off" : atlas.data ? "on" : "loading", mapSeq: atlas.seq, n: ++told, seq: asked });
  }

  // A few words over the picture when something goes wrong after the first photo, when the waiting screen is gone.
  var toastTimer = null;
  function trouble(words) {
    toast.textContent = words;
    toast.style.opacity = 1;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.style.opacity = 0; }, 8000);
  }
  function calm() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    toast.style.opacity = 0;
  }

  function names(list) {
    var who = (Array.isArray(list) ? list : []).map(function (n) { return text(n, 60); }).filter(Boolean).slice(0, 12);
    if (!who.length) return "";
    if (who.length === 1) return "With " + who[0];
    return "With " + who.slice(0, -1).join(", ") + " and " + who[who.length - 1];
  }

  // A patch of map tiles centred on the place, with a pin in the middle.
  function drawMap(lat, lng) {
    lat = Number(lat); lng = Number(lng);
    if (!TILES || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 85 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) { map.style.opacity = 0; return; }
    var zoom = 10, n = Math.pow(2, zoom), size = 256;
    var x = ((lng + 180) / 360) * n;
    var rad = (lat * Math.PI) / 180;
    var y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
    var cx = Math.floor(x), cy = Math.floor(y);
    while (mapTiles.firstChild) mapTiles.removeChild(mapTiles.firstChild);
    for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) {
      var ty = cy + j;
      if (ty < 0 || ty >= n) continue;
      var tx = (((cx + i) % n) + n) % n;
      var img = document.createElement("img");
      img.alt = "";
      img.src = TILES.replace("{z}", zoom).replace("{x}", tx).replace("{y}", ty);
      img.style.left = (i * size - (x - cx) * size) + "px";
      img.style.top = (j * size - (y - cy) * size) + "px";
      mapTiles.appendChild(img);
    }
    map.style.opacity = 1;
  }

  // A map that fills the screen and follows the map on the phone: its routes and where its photographs were taken,
  // from an address the album signed (see lib/cast/map), drawn on the same tiles as the small map in the corner.
  var MAPDATA = __MAPDATA__;
  var bigmap = $("bigmap"), bigTiles = $("bigmap-tiles"), bigLines = $("bigmap-lines"), bigTitle = $("bigmap-title");
  // seq: the number the phone that asked for this map put on its question, said back as mapSeq.
  var atlas = { on: false, address: "", data: null, failed: false, lat: 20, lng: 0, zoom: 2, box: null, seq: null };
  var tiles = {};
  var drawing = false;

  function wx(lng, z) { return ((lng + 180) / 360) * 256 * Math.pow(2, z); }
  function wy(lat, z) {
    lat = Math.max(-85, Math.min(85, lat));
    var r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 256 * Math.pow(2, z);
  }
  function num(x, lo, hi) { x = Number(x); return isFinite(x) && x >= lo && x <= hi ? x : null; }

  // The zoom at which a box fills the screen, as the phone's view does.
  function fit(box) {
    var W = window.innerWidth || 1280, H = window.innerHeight || 720;
    var dx = wx(box[2], 0) - wx(box[0], 0), dy = wy(box[1], 0) - wy(box[3], 0);
    if (!(dx > 0) || !(dy >= 0)) return null;
    var z = Math.min(Math.log(W / dx) / Math.LN2, dy > 0 ? Math.log(H / dy) / Math.LN2 : 18);
    return Math.max(1, Math.min(18, z));
  }

  function setView(m) {
    var lat = num(m.lat, -85, 85), lng = num(m.lng, -180, 180), zoom = num(m.zoom, 0, 22);
    var box = Array.isArray(m.box) && m.box.length === 4 ? m.box.map(Number) : null;
    if (box && box.every(isFinite)) {
      var z = fit(box);
      if (z !== null) zoom = z;
      if (lat === null || lng === null) { lng = (box[0] + box[2]) / 2; lat = (box[1] + box[3]) / 2; }
    }
    if (lat !== null) atlas.lat = lat;
    if (lng !== null) atlas.lng = lng;
    if (zoom !== null) atlas.zoom = Math.max(1, Math.min(18, zoom));
  }

  function later(f) { if (window.requestAnimationFrame) window.requestAnimationFrame(f); else setTimeout(f, 16); }
  function redraw() {
    if (drawing) return;
    drawing = true;
    later(function () { drawing = false; drawAtlas(); });
  }

  function drawAtlas() {
    if (!atlas.on) return;
    var W = window.innerWidth || 1280, H = window.innerHeight || 720;
    var z = atlas.zoom, tz = Math.floor(z), scale = Math.pow(2, z - tz), n = Math.pow(2, tz);
    var cx = wx(atlas.lng, tz), cy = wy(atlas.lat, tz);
    var want = {};
    if (TILES) {
      var x0 = Math.floor((cx - W / 2 / scale) / 256), x1 = Math.floor((cx + W / 2 / scale) / 256);
      var y0 = Math.max(0, Math.floor((cy - H / 2 / scale) / 256)), y1 = Math.min(n - 1, Math.floor((cy + H / 2 / scale) / 256));
      for (var ty = y0; ty <= y1; ty++) for (var tx = x0; tx <= x1; tx++) {
        var key = tz + "/" + tx + "/" + ty;
        var img = tiles[key];
        if (!img) {
          img = document.createElement("img");
          img.alt = "";
          img.src = TILES.replace("{z}", tz).replace("{x}", ((tx % n) + n) % n).replace("{y}", ty);
          tiles[key] = img;
          bigTiles.appendChild(img);
        }
        img.style.left = Math.floor((tx * 256 - cx) * scale + W / 2) + "px";
        img.style.top = Math.floor((ty * 256 - cy) * scale + H / 2) + "px";
        img.style.width = img.style.height = Math.ceil(256 * scale) + 1 + "px";
        want[key] = true;
      }
    }
    // Tiles off the screen are let go, so a Chromecast's little memory is not filled with them.
    for (var k in tiles) if (!want[k]) { if (tiles[k].parentNode) tiles[k].parentNode.removeChild(tiles[k]); delete tiles[k]; }

    var ctx = bigLines.getContext && bigLines.getContext("2d");
    if (!ctx) return;
    if (bigLines.width !== W) bigLines.width = W;
    if (bigLines.height !== H) bigLines.height = H;
    ctx.clearRect(0, 0, W, H);
    var ox = wx(atlas.lng, z) - W / 2, oy = wy(atlas.lat, z) - H / 2;
    var d = atlas.data;
    if (!d) return;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    (d.lines || []).forEach(function (line) {
      var pts = Array.isArray(line.points) ? line.points : [];
      if (pts.length < 2) return;
      for (var pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (var i = 0; i < pts.length; i++) {
          var px = wx(pts[i][0], z) - ox, py = wy(pts[i][1], z) - oy;
          if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        }
        ctx.strokeStyle = pass ? (/^#[0-9a-fA-F]{3,8}$/.test(line.colour) ? line.colour : "#2563eb") : "#ffffff";
        ctx.lineWidth = pass ? 5 : 9;
        ctx.stroke();
      }
    });
    // Photographs close together on the screen are one numbered circle, as on the phone.
    var cells = {};
    function put(lng, lat, count) {
      var px = wx(lng, z) - ox, py = wy(lat, z) - oy;
      if (px < -40 || py < -40 || px > W + 40 || py > H + 40) return;
      var key = Math.floor(px / 56) + ":" + Math.floor(py / 56);
      var c = cells[key] || (cells[key] = { x: 0, y: 0, n: 0, w: 0 });
      c.x += px * count; c.y += py * count; c.w += count; c.n += count;
    }
    (d.pins || []).forEach(function (p) { put(p[0], p[1], 1); });
    (d.groups || []).forEach(function (g) { if (Array.isArray(g.at)) put(g.at[0], g.at[1], Math.max(1, Number(g.n) || 1)); });
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (var key2 in cells) {
      var c = cells[key2], x = c.x / c.w, y = c.y / c.w;
      var r = c.n > 1 ? Math.min(30, 16 + Math.log(c.n) * 3) : 10;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "#e07a2f"; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = "#ffffff"; ctx.stroke();
      if (c.n > 1) { ctx.fillStyle = "#ffffff"; ctx.font = "bold 18px 'Atkinson Hyperlegible', Arial, sans-serif"; ctx.fillText(c.n > 999 ? Math.round(c.n / 100) / 10 + "k" : String(c.n), x, y); }
    }
  }

  function showAtlas(m) {
    if (typeof m.data !== "string" || !MAPDATA.test(m.data)) { atlas.failed = true; tellState(); return; }
    stopClip();
    // A photo still on its way (held behind a day card, say) may still land under the map, but its clip and the one
    // fetched ahead do not start: no sound from a video nobody can see.
    turn++;
    card.style.opacity = 0;
    atlas.on = true;
    bigTitle.textContent = text(m.title, 120);
    bigmap.style.display = "block";
    bigmap.style.opacity = 1;
    setView(m);
    if (m.data === atlas.address && atlas.data) { atlas.failed = false; redraw(); tellState(); return; }
    atlas.address = m.data;
    atlas.data = null;
    atlas.failed = false;
    tellState();
    var address = m.data;
    fetch(address, { credentials: "omit" }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(function (d) {
      if (address !== atlas.address) return;
      atlas.data = d && typeof d === "object" ? d : { lines: [], pins: [], groups: [] };
      // Asked for with no place of its own: the map opens on all of it.
      if (!isFinite(Number(m.lat)) && !Array.isArray(m.box) && Array.isArray(atlas.data.bounds)) setView({ box: atlas.data.bounds });
      redraw();
      tellState();
    }).catch(function () {
      if (address !== atlas.address) return;
      atlas.failed = true;
      atlas.address = "";
      if (expired(address)) say({ type: "stale", what: "map", n: ++told, seq: asked });
      else if (atlas.on) trouble("The map would not come from the album. Check this television's internet.");
      tellState();
    });
  }

  function hideAtlas() {
    atlas.failed = false;
    if (!atlas.on) return;
    atlas.on = false;
    bigmap.style.opacity = 0;
    bigmap.style.display = "none";
  }

  function resumeMusic() {
    if (musicHeld) { musicHeld = false; var p = audio.play(); if (p && p.catch) p.catch(function () {}); }
  }

  function stopClip() {
    if (!clip.getAttribute("src")) return;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
    clip.style.opacity = 0;
    resumeMusic();
  }

  function captionFor(m) {
    capTitle.textContent = text(m.title);
    capWhere.textContent = [text(m.day, 80), text(m.place)].filter(Boolean).join(" · ");
    capWho.textContent = names(m.people);
    caption.style.opacity = capTitle.textContent || capWhere.textContent || capWho.textContent ? 1 : 0;
  }

  function showPhoto(m) {
    // A photo asked for (a pin tapped on the phone's map, or the slideshow) puts the full map away.
    hideAtlas();
    if (!good(m.url)) {
      state.failed = text(m.id, 64) || null;
      note("A phone asked for a photo this page does not know how to fetch.");
      tellState();
      return;
    }
    var id = text(m.id, 64) || null;
    var seconds = Number(m.seconds);
    if (seconds >= 2 && seconds <= 600) state.seconds = seconds;
    // The photo already on the screen, asked for again (the map turned on or off, a reply that went astray): it stays
    // as it is, without fading in again or starting its clip over, and the phone is told it is up.
    if (id && id === state.shown && id === state.id && m.url === state.url && (good(m.video) ? m.video : "") === shownVideo) {
      captionFor(m);
      drawMap(m.lat, m.lng);
      tellState();
      return;
    }
    // The same photo asked for again while it is still on its way: it is not fetched twice.
    if (id && id === state.id && m.url === state.url && state.shown !== id && !state.failed) {
      tellState();
      return;
    }
    var mine = ++turn;
    var announce = text(m.card, 80);
    var wait = 0;
    if (announce && announce !== lastCard) {
      cardDay.textContent = announce;
      cardShow.textContent = text(m.show, 80);
      card.style.opacity = 1;
      // Long enough to read across a room.
      wait = 4000;
    }
    lastCard = announce || lastCard;

    state.id = id;
    state.title = text(m.title); state.day = text(m.day, 80); state.place = text(m.place); state.show = text(m.show, 80);
    state.thumb = typeof m.thumb === "string" && THUMB.test(m.thumb) ? m.thumb : "";
    state.url = m.url;
    state.failed = null;
    note("Fetching the photo…");
    tellState();

    var began = Date.now();
    var pre = new Image();
    pre.alt = "";
    var address = picture(m.url);
    pre.onload = function () {
      setTimeout(function () {
        // A newer picture is already up: this one is too late.
        if (mine < landed) return;
        landed = mine;
        stopClip();
        // The picture that came is the one put up, so it is on the screen the moment it is said to be.
        var old = layers[1 - top];
        pre.className = "slide";
        pre.style.animation = "none";
        if (old.parentNode) old.parentNode.replaceChild(pre, old);
        layers[1 - top] = pre;
        // Reading a size makes the browser take the new picture's starting place before it fades in and drifts.
        void pre.offsetWidth;
        pre.style.animation = (pans++ % 2 ? "drift-a " : "drift-b ") + Math.max(8, state.seconds + 3) + "s ease-out forwards";
        pre.style.opacity = 1;
        layers[top].style.opacity = 0;
        top = 1 - top;
        idle.style.display = "none";
        if (mine === turn) card.style.opacity = 0;
        calm();
        state.shown = id;
        shownVideo = "";
        tellState();

        captionFor(m);
        drawMap(m.lat, m.lng);

        if (good(m.video) && mine === turn) {
          shownVideo = m.video;
          clip.src = m.video;
          clip.style.opacity = 1;
          if (songs.length && !audio.paused) { musicHeld = true; audio.pause(); }
          var p = clip.play();
          if (p && p.catch) p.catch(function () {});
        }
        if (good(m.next) && mine === turn) { var ahead = new Image(); ahead.src = picture(m.next); }
      }, Math.max(0, wait - (Date.now() - began)));
    };
    pre.onerror = function () {
      // The sharper copy would not come: the ordinary one is asked for before giving up.
      if (address !== m.url) { address = m.url; pre.src = address; return; }
      if (mine !== turn) return;
      card.style.opacity = 0;
      state.failed = id;
      if (expired(m.url)) {
        // Its address has run out: the phone is asked for a fresh one rather than this one being tried again.
        say({ type: "stale", what: "photo", id: id, n: ++told, seq: asked });
        note("Waiting for the phone to send the photo again.");
      } else {
        note("The photo would not come from the album. Check this television's internet.");
        if (state.shown) trouble("A photo would not come from the album. Check this television's internet.");
      }
      tellState();
    };
    pre.src = address;
  }

  clip.addEventListener("ended", function () {
    resumeMusic();
    say({ type: "clipEnded", id: state.id });
  });
  // A clip that will not play is put away as one that ended is, so the music comes back and the show moves on.
  clip.addEventListener("error", function () {
    if (!clip.getAttribute("src")) return;
    stopClip();
    say({ type: "clipEnded", id: state.id });
  });

  function play(i) {
    if (!songs.length) { audio.pause(); audio.removeAttribute("src"); musicHeld = false; tell(); return; }
    at = ((i % songs.length) + songs.length) % songs.length;
    audio.src = songs[at];
    // A clip that is playing keeps the floor; the music comes back when it ends.
    if (clip.getAttribute("src") && !clip.ended) { musicHeld = true; tell(); return; }
    var p = audio.play();
    if (p && p.catch) p.catch(function () {});
  }

  function setMusic(m) {
    var list = (Array.isArray(m.songs) ? m.songs : []).filter(good).slice(0, 500);
    if (m.shuffle) {
      for (var i = list.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = list[i]; list[i] = list[j]; list[j] = t; }
    }
    // The same songs with fresh addresses: the one playing carries on, and the next is fetched by its new address.
    if (m.keep && list.length && list.length === songs.length && audio.getAttribute("src")) {
      songs = list;
      tell();
      return;
    }
    songs = list;
    misses = 0;
    var start = Number(m.start);
    play(start >= 0 && start < list.length ? Math.floor(start) : 0);
  }

  audio.addEventListener("ended", function () { play(at + 1); });
  // A song that will not play (its address ran out, the file is gone) is passed over. Once every song has failed in
  // a row, or the addresses have run out, the music stops and the phones are asked for fresh addresses: it never
  // goes round asking the album for songs that will not come.
  audio.addEventListener("error", function () {
    if (!songs.length || !audio.getAttribute("src")) return;
    misses++;
    if (expired(songs[at]) || misses >= songs.length) {
      audio.pause();
      audio.removeAttribute("src");
      musicHeld = false;
      say({ type: "stale", what: "music", index: at, n: ++told, seq: asked });
      tell();
      return;
    }
    setTimeout(function () { play(at + 1); }, 1500);
  });
  audio.addEventListener("playing", function () { misses = 0; tell(); });
  audio.addEventListener("pause", tell);

  // A slideshow nobody has touched for two hours, and that is not moving on by itself, is over: a photo is not left
  // on the television all night because a phone in the house is still connected.
  var quiet = null;
  function stir() {
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(function () { if (!state.playing) context.stop(); else stir(); }, 2 * 60 * 60 * 1000);
  }

  // The phone that was moving the slideshow on has gone. It is given a minute to come back (a Wi-Fi blink) before
  // the slideshow is said to have stopped, so it carries on by itself when it does.
  var driverGone = null;
  function dropDriver() {
    if (driverGone) { clearTimeout(driverGone); driverGone = null; }
    state.playing = false; state.driver = null; driverSender = null;
  }

  context.addCustomMessageListener(NS, function (event) {
    var m = event && event.data;
    if (!m || typeof m !== "object") return;
    if (typeof m.seq === "number" && isFinite(m.seq)) asked = m.seq;
    stir();
    if (m.type === "photo") showPhoto(m);
    else if (m.type === "playing") {
      if (driverGone) { clearTimeout(driverGone); driverGone = null; }
      state.playing = Boolean(m.on);
      state.driver = state.playing ? text(m.from, 64) || null : null;
      driverSender = state.playing ? event.senderId : null;
      var s = Number(m.seconds);
      if (s >= 2 && s <= 600) state.seconds = s;
      tellState();
    }
    else if (m.type === "hello") { tellState(); tell(); }
    else if (m.type === "music") setMusic(m);
    else if (m.type === "musicPause") { musicHeld = false; audio.pause(); tell(); }
    else if (m.type === "musicPlay") { if (songs.length) { if (!audio.getAttribute("src")) play(at); else { var p = audio.play(); if (p && p.catch) p.catch(function () {}); } } tell(); }
    else if (m.type === "musicNext") play(at + 1);
    else if (m.type === "map") {
      atlas.seq = typeof m.seq === "number" && isFinite(m.seq) ? m.seq : null;
      // A slideshow playing from any phone stops for the map; told so in the state below, that phone stops sending photos.
      if (state.playing) dropDriver();
      showAtlas(m);
    }
    else if (m.type === "mapView") { if (atlas.on) { setView(m); redraw(); } }
    else if (m.type === "mapOff") { hideAtlas(); tellState(); }
    else if (m.type === "volume") { var v = Number(m.level); if (v >= 0 && v <= 1) audio.volume = v; tell(); }
  });

  // A phone that walks out of the house cannot say stop. With nobody connected for ten minutes the page closes,
  // so the music does not go round all night; a phone whose Wi-Fi only blinked is back long before that.
  var leaving = null;
  function watchSenders(event) {
    var none = context.getSenders().length === 0;
    if (none && !leaving) leaving = setTimeout(function () { context.stop(); }, 10 * 60 * 1000);
    if (!none && leaving) { clearTimeout(leaving); leaving = null; }
    if (!state.shown) note(none ? "Waiting for a phone." : "A phone is connected. Waiting for it to send a photo.");
    if (event && event.type === cast.framework.system.EventType.SENDER_DISCONNECTED && driverSender && event.senderId === driverSender) {
      driverSender = null;
      if (driverGone) clearTimeout(driverGone);
      driverGone = setTimeout(function () { dropDriver(); tellState(); }, 60 * 1000);
    }
    tellState();
  }
  context.addEventListener(cast.framework.system.EventType.SENDER_DISCONNECTED, watchSenders);
  context.addEventListener(cast.framework.system.EventType.SENDER_CONNECTED, watchSenders);

  // The television switched off with its own remote, or turned over to another input: the music is paused and the
  // phones are told, and after five minutes like that the page closes, so nothing plays to a dark screen.
  var hidden = null;
  var pausedForAway = false;
  function setAway(now) {
    if (now === away) return;
    away = now;
    if (away) {
      if (songs.length && !audio.paused) { pausedForAway = true; audio.pause(); }
      hidden = setTimeout(function () { context.stop(); }, 5 * 60 * 1000);
    } else {
      if (hidden) { clearTimeout(hidden); hidden = null; }
      if (pausedForAway) { pausedForAway = false; var p = audio.play(); if (p && p.catch) p.catch(function () {}); }
    }
    tellState();
  }
  var events = cast.framework.system.EventType;
  if (events.STANDBY_CHANGED) context.addEventListener(events.STANDBY_CHANGED, function (e) { setAway(Boolean(e && e.isStandby)); });
  if (events.VISIBILITY_CHANGED) context.addEventListener(events.VISIBILITY_CHANGED, function (e) { setAway(Boolean(e && e.isVisible === false)); });

  var options = new cast.framework.CastReceiverOptions();
  // A slideshow is watched for an evening without the television being asked anything; it must not give up after five minutes.
  options.disableIdleTimeout = true;
  // The page shows and plays things itself, so Google's own player is not loaded.
  options.skipPlayersLoad = true;
  options.customNamespaces = {};
  options.customNamespaces[NS] = cast.framework.system.MessageType.JSON;
  note("Waiting for a phone.");
  stir();
  context.start(options);
})();
`;

/** The script alone, with the album's own values in it. Exported so a test can check it is sound JavaScript. */
export function receiverScript(): string {
  // The map's tiles come from wherever the album's own maps get theirs; only a plain https template is passed on.
  const template = process.env.NEXT_PUBLIC_TILE_URL || DEFAULT_TILES;
  const tiles = /^https:\/\/[A-Za-z0-9.{}\/_?=&%-]+$/.test(template) ? template : "";
  return SCRIPT.replace("__NS__", () => CAST_NAMESPACE)
    .replace("__OK__", () => CAST_ADDRESS.toString())
    .replace("__THUMB__", () => CAST_THUMB.toString())
    .replace("__MAPDATA__", () => CAST_MAP_DATA.toString())
    .replace("__TILES__", () => tiles);
}

/** The whole page, as text. It is the same for everybody and says nothing about the album but its name. */
export function receiverPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Family Album</title>
<meta name="robots" content="noindex">
<!-- The album's own typeface, drawn for low vision; a television has none of its own. -->
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:wght@400;700&display=swap">
<style>
html,body{margin:0;height:100%;background:#000;color:#fff;font-family:"Atkinson Hyperlegible",Arial,Helvetica,sans-serif;overflow:hidden}
img.slide,#clip{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity 1.2s ease}
#clip{background:#000}
@keyframes drift-a{from{transform:scale(1) translate(0,0)}to{transform:scale(1.07) translate(-1.2%,-.8%)}}
@keyframes drift-b{from{transform:scale(1.07) translate(1.2%,.8%)}to{transform:scale(1) translate(0,0)}}
#caption{position:absolute;left:4vw;bottom:5vh;max-width:64vw;padding:.6vw 1.1vw;background:rgba(0,0,0,.75);border-radius:.6vw;opacity:0;transition:opacity 1.2s ease}
#cap-title{font-size:2.8vw;line-height:1.25;font-weight:bold}
#cap-where,#cap-who{font-size:2.4vw;line-height:1.3;color:#fff}
#cap-title:empty,#cap-where:empty,#cap-who:empty{display:none}
#map{position:absolute;right:4vw;bottom:5vh;width:17vw;height:17vw;border-radius:.8vw;overflow:hidden;border:.2vw solid rgba(255,255,255,.85);background:#223;opacity:0;transition:opacity 1.2s ease}
#map-tiles{position:absolute;left:50%;top:50%}
#map-tiles img{position:absolute;width:256px;height:256px;max-width:none}
#map-pin{position:absolute;left:50%;top:50%;width:1.4vw;height:1.4vw;margin:-.7vw 0 0 -.7vw;border-radius:50%;background:#e07a2f;border:.25vw solid #fff;box-sizing:border-box}
#map-credit{position:absolute;right:0;bottom:0;font-size:.75vw;padding:0 .3vw;background:rgba(255,255,255,.8);color:#222}
#card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;background:rgba(8,12,20,.92);opacity:0;transition:opacity .8s ease}
#card-day{font-size:5vw;font-weight:bold;padding:0 6vw}
#card-show{font-size:2.4vw;color:#cfd6e0;margin-top:1.2vw}
#idle{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:4vw;color:#cfd6e0}
#status{font-size:2vw;color:#cfd6e0;margin-top:1.5vw;padding:0 8vw;text-align:center}
#screen{font-size:1.3vw;color:#7d8794;margin-top:1vw}
#toast{position:absolute;left:50%;top:5vh;transform:translateX(-50%);max-width:80vw;padding:1vw 2vw;background:#5c0f0f;color:#fff;font-size:2.4vw;border-radius:.6vw;text-align:center;opacity:0;transition:opacity .6s ease}
#toast:empty{display:none}
#bigmap{position:absolute;inset:0;background:#dfe3e8;overflow:hidden;display:none;opacity:0;transition:opacity .6s ease}
#bigmap-tiles img{position:absolute;max-width:none}
#bigmap-lines{position:absolute;inset:0}
#bigmap-title{position:absolute;left:4vw;top:5vh;max-width:70vw;padding:.6vw 1.1vw;background:rgba(0,0,0,.75);border-radius:.6vw;font-size:2.8vw;font-weight:bold}
#bigmap-title:empty{display:none}
#bigmap-credit{position:absolute;right:0;bottom:0;font-size:1vw;padding:0 .4vw;background:rgba(255,255,255,.85);color:#222}
</style>
</head>
<body>
<div id="idle"><div>Family Album</div><div id="status">Starting…</div><div id="screen"></div></div>
<img id="a" class="slide" alt="">
<img id="b" class="slide" alt="">
<video id="clip" playsinline></video>
<div id="map"><div id="map-tiles"></div><div id="map-pin"></div><div id="map-credit">© OpenStreetMap</div></div>
<div id="caption"><div id="cap-title"></div><div id="cap-where"></div><div id="cap-who"></div></div>
<div id="card"><div id="card-day"></div><div id="card-show"></div></div>
<div id="bigmap"><div id="bigmap-tiles"></div><canvas id="bigmap-lines"></canvas><div id="bigmap-title"></div><div id="bigmap-credit">© OpenStreetMap contributors</div></div>
<div id="toast" role="status"></div>
<audio id="music" preload="auto"></audio>
<script src="https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js"></script>
<script>${receiverScript()}</script>
</body>
</html>
`;
}
