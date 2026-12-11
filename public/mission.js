// Kage mission flow: Connect -> New Mission -> Deploy Kage
(function () {
  var W3 = "https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/lib/index.iife.min.js";
  var wallet = null; // base58 address
  var preview = null;
  var mode = "sim";
  var timer = null;
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var usd = function (v, d) { return "$" + Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); };
  var num = function (v) { return Number(v || 0).toLocaleString("en-US", { maximumFractionDigits: 4 }); };
  var short = function (a) { return a ? a.slice(0, 4) + "…" + a.slice(-4) : ""; };
  var $ = function (id) { return document.getElementById(id); };

  function provider() {
    if (window.phantom && window.phantom.solana) return window.phantom.solana;
    if (window.solflare && window.solflare.isSolflare) return window.solflare;
    if (window.backpack && window.backpack.solana) return window.backpack.solana;
    return window.solana || null;
  }

  function loadWeb3() {
    return new Promise(function (ok, fail) {
      if (window.solanaWeb3) return ok(window.solanaWeb3);
      var s = document.createElement("script");
      s.src = W3; s.onload = function () { ok(window.solanaWeb3); }; s.onerror = function () { fail(new Error("Could not load Solana library")); };
      document.head.appendChild(s);
    });
  }

  async function connect() {
    var p = provider();
    if (!p) {
      if (/Android|iPhone|iPad/i.test(navigator.userAgent)) { location.href = "https://phantom.app/ul/browse/" + encodeURIComponent(location.href) + "?ref=" + encodeURIComponent(location.origin); return null; }
      alert("No Solana wallet found. Install Phantom, Solflare or Backpack, then reload."); return null;
    }
    var r = await p.connect();
    var pk = (r && r.publicKey) || p.publicKey;
    wallet = pk.toString();
    paintWallet();
    if ($("mm").classList.contains("open")) { loadTokens(); refreshPreview(); }
    return wallet;
  }

  // Re-check the wallet right before signing: Phantom may have disconnected the site or switched accounts
  async function ensureConnected() {
    var p = provider();
    if (!p) return connect();
    var r = await p.connect();
    var pk = (r && r.publicKey) || p.publicKey;
    wallet = pk.toString();
    paintWallet();
    return wallet;
  }

  function paintWallet() {
    var b = $("btn-wallet");
    if (!b) return;
    b.textContent = wallet ? "● " + short(wallet) : "Connect";
    b.classList.toggle("on", !!wallet);
    var s1 = $("st-1");
    if (s1) s1.className = wallet ? "done" : "on";
  }

  async function signAndSend(base64) {
    var web3 = await loadWeb3();
    var tx = web3.Transaction.from(Uint8Array.from(atob(base64), function (c) { return c.charCodeAt(0); }));
    var r = await provider().signAndSendTransaction(tx);
    return typeof r === "string" ? r : r.signature;
  }

  async function api(path, opts) {
    var r = await fetch(path, opts);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error || j.message || "Request failed (" + r.status + ")");
    return j;
  }

  // ---------- modal ----------
  function buildModal() {
    var bg = document.createElement("div");
    bg.className = "modal-bg"; bg.id = "mm";
    bg.innerHTML =
      '<div class="modal">' +
      '<div class="m-head"><div><span class="label" style="color:var(--g6)">影 Kage</span><h2>New Mission</h2>' +
      '<p>Tell Kage what to sell and the limits it must respect. It does the rest on its own.</p></div>' +
      '<button class="m-x" id="mm-x">ESC ✕</button></div>' +
      '<div class="steps3"><div id="st-1" class="on"><b>01</b>Connect</div><div id="st-2"><b>02</b>New Mission</div><div id="st-3"><b>03</b>Deploy Kage</div></div>' +
      '<div class="m-grid"><div>' +
      '<div class="fld"><label>Mode <span id="f-modenote"></span></label><div class="seg" id="f-mode"><button type="button" data-m="sim" class="on">Simulation</button><button type="button" data-m="live">Live · real swaps</button></div></div>' +
      '<div class="fld" id="f-tokfld"><label>Token <span id="f-sym"></span></label><div class="tok-list" id="f-tokens"></div><button type="button" class="tok-paste" id="f-paste">Paste a mint instead</button><input id="f-mint" class="hidden-mint" placeholder="Paste the token mint address" spellcheck="false"></div>' +
      '<div class="fld"><label>Amount to sell <span id="f-bal"></span></label><div class="inl"><input id="f-amt" type="number" min="0" step="any" placeholder="0"><button class="mini" id="f-max" type="button">MAX</button></div></div>' +
      '<div class="row2"><div class="fld"><label>Finish within</label><select id="f-hours"><option value="0.5">30 minutes</option><option value="1" selected>1 hour</option><option value="6">6 hours</option><option value="24">24 hours</option><option value="72">3 days</option><option value="168">7 days</option></select></div>' +
      '<div class="fld"><label>Max impact / sale</label><select id="f-imp"><option value="0.5">0.5%</option><option value="1">1%</option><option value="1.5" selected>1.5%</option><option value="2.5">2.5%</option><option value="5">5%</option></select></div></div>' +
      '<div class="fld"><label>Auto-stop if price drops</label><select id="f-stop"><option value="10">10%</option><option value="20" selected>20%</option><option value="35">35%</option><option value="50">50%</option></select>' +
      '<div class="hint">Kage refuses any quote more than 3% below the CoinGecko market price.</div></div>' +
      '</div><div><div class="pv" id="pv"><div class="pv-empty">Paste a token mint to see liquidity and what dumping would cost.</div></div>' +
      '<button class="deploy" id="f-deploy" disabled>Deploy Kage</button><div class="m-msg" id="f-msg"></div></div></div></div>';
    document.body.appendChild(bg);
    bg.addEventListener("click", function (e) { if (e.target === bg) close(); });
    $("mm-x").onclick = close;
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
    ["f-mint", "f-amt", "f-imp"].forEach(function (id) { $(id).addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(refreshPreview, 450); }); });
    $("f-imp").addEventListener("change", refreshPreview);
    $("f-max").onclick = function () { if (preview && preview.balance) { $("f-amt").value = preview.balance; refreshPreview(); } else if (!wallet) connect(); };
    $("f-deploy").onclick = deploy;
    $("f-paste").onclick = function () { $("f-tokfld").classList.add("show-mint"); $("f-mint").focus(); };
    document.querySelectorAll("#f-mode button").forEach(function (b) {
      b.onclick = function () {
        if (b.disabled) return;
        mode = b.dataset.m;
        document.querySelectorAll("#f-mode button").forEach(function (x) { x.classList.toggle("on", x === b); });
        refreshPreview();
      };
    });
  }

  function paintMode(p) {
    var live = document.querySelector('#f-mode button[data-m="live"]');
    if (!live || !p) return;
    live.disabled = !p.liveEnabled;
    live.title = p.liveEnabled ? "" : "Live missions are disabled on this server";
    if (!p.liveEnabled && mode === "live") { mode = "sim"; document.querySelectorAll("#f-mode button").forEach(function (x) { x.classList.toggle("on", x.dataset.m === "sim"); }); }
    $("f-modenote").textContent = p.liveEnabled ? (mode === "live" ? "max $" + p.maxLiveUsd + " per mission" : "") : "live off on this server";
  }

  // ---------- token picker: reads the connected wallet, labels and prices via CoinGecko ----------
  var tokens = [];
  async function loadTokens() {
    var box = $("f-tokens");
    if (!box) return;
    if (!wallet) {
      box.innerHTML = '<div class="tok-empty">Connect your wallet to pick a token you hold. <button type="button" class="mini" id="f-tokconnect">Connect</button></div>';
      $("f-tokconnect").onclick = connect;
      return;
    }
    box.innerHTML = '<div class="tok-empty">Reading your wallet…</div>';
    try {
      var r = await api("/api/wallet/tokens?owner=" + wallet);
      tokens = r.tokens || [];
      if (!tokens.length) {
        box.innerHTML = '<div class="tok-empty">No tokens to sell in this wallet (USDC is skipped). Paste a mint to run a simulation.</div>';
        $("f-tokfld").classList.add("show-mint");
        return;
      }
      box.innerHTML = tokens.map(function (t, i) {
        var icon = t.image ? '<img src="' + esc(t.image) + '" alt="" loading="lazy" onerror="this.outerHTML=\'<span class=ph>' + esc(t.symbol.slice(0, 2)) + '</span>\'">' : '<span class="ph">' + esc(t.symbol.slice(0, 2)) + "</span>";
        return '<div class="tok" data-i="' + i + '">' + icon + '<div><b>' + esc(t.symbol) + "</b><small>" + esc(t.name) + (t.listed ? "" : " · not on CoinGecko") + '</small></div><div class="v">' + num(t.amount) + "<small>" + (t.valueUsd ? usd(t.valueUsd) : "—") + "</small></div></div>";
      }).join("");
      box.querySelectorAll(".tok").forEach(function (row) {
        row.onclick = function () {
          var t = tokens[Number(row.dataset.i)];
          box.querySelectorAll(".tok").forEach(function (x) { x.classList.toggle("on", x === row); });
          $("f-mint").value = t.mint;
          $("f-amt").value = t.amount;
          refreshPreview();
        };
      });
      var cur = $("f-mint").value.trim();
      if (cur) box.querySelectorAll(".tok").forEach(function (row) { if (tokens[Number(row.dataset.i)].mint === cur) row.classList.add("on"); });
    } catch (e) {
      box.innerHTML = '<div class="tok-empty" style="color:var(--red)">' + esc(e.message) + "</div>";
      $("f-tokfld").classList.add("show-mint");
    }
  }

  function open() { $("mm").classList.add("open"); paintWallet(); loadTokens(); }
  function close() { $("mm").classList.remove("open"); }

  async function refreshPreview() {
    var mint = $("f-mint").value.trim();
    var amt = Number($("f-amt").value || 0);
    var msg = $("f-msg"); msg.textContent = ""; msg.className = "m-msg";
    if (mint.length < 32) { $("pv").innerHTML = '<div class="pv-empty">Paste a token mint to see liquidity and what dumping would cost.</div>'; $("f-deploy").disabled = true; return; }
    $("pv").innerHTML = '<div class="pv-empty">Reading CoinGecko onchain data…</div>';
    try {
      var q = "/api/mission/preview?mint=" + encodeURIComponent(mint) + "&amount=" + amt + (wallet ? "&owner=" + wallet : "");
      var p = await api(q);
      preview = p;
      paintMode(p);
      $("f-sym").textContent = p.symbol || "";
      $("f-bal").textContent = p.balance != null ? "wallet: " + num(p.balance) : "";
      var imp = Number($("f-imp").value) / 100;
      var cap = p.deepestPool ? (p.deepestPool.tokenSideUsd * imp) / (1 - imp) : 0;
      var value = amt * p.priceUsd;
      var sales = cap > 0 ? Math.max(1, Math.ceil(value / cap)) : 0;
      var html =
        '<div class="pv-title"><b>' + esc(p.symbol) + '</b><span class="label">' + esc(p.name || "") + "</span></div>" +
        '<div class="pv-row"><span>Market price</span><b>$' + Number(p.priceUsd).toPrecision(5) + "</b></div>" +
        '<div class="pv-row"><span>Pool liquidity</span><b>' + usd(p.liquidityUsd, 0) + "</b></div>" +
        '<div class="pv-row"><span>Deepest pool</span><b>' + esc(p.deepestPool ? p.deepestPool.name : "none") + "</b></div>" +
        '<div class="pv-row"><span>Max safe sale at ' + (imp * 100) + "%</span><b>" + usd(cap) + "</b></div>" +
        (amt > 0 ? '<div class="pv-row"><span>Bag value</span><b>' + usd(value) + "</b></div>" + '<div class="pv-row"><span>Est. sales needed</span><b>' + sales + "</b></div>" : "");
      if (p.dump) html += '<div class="pv-dump"><span class="label">Dump it all at once</span><div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:8px"><b>-' + p.dump.lossPct.toFixed(2) + '%</b><span class="mono" style="font-size:12px">' + usd(p.dump.receivedUsd) + " of " + usd(p.dump.valueUsd) + "</span></div><p>Real Jupiter quote, not executed. Kage splits the sale to avoid most of this.</p></div>";
      html += mode === "live"
        ? '<div class="live-warn"><b>LIVE · REAL SWAPS</b>You sign one deposit to Kage\'s agent wallet. Kage sells it on Jupiter and sends the USDC and any leftovers back to your wallet when the mission ends or you abort. Max $' + p.maxLiveUsd + " per mission on this server.</div>"
        : '<div class="hint" style="margin-top:10px">SIM: real market data and real Jupiter quotes, no swaps and no deposit.</div>';
      $("pv").innerHTML = html;
      var tooBig = mode === "live" && value > p.maxLiveUsd;
      var ok = amt > 0 && p.deepestPool && (mode !== "live" || !wallet || (p.balance >= amt && !tooBig));
      $("f-deploy").disabled = !ok;
      $("f-deploy").textContent = mode === "live" ? (wallet ? "Deploy Kage · live" : "Connect to deploy") : "Deploy Kage · simulation";
      $("f-deploy").classList.toggle("live", mode === "live");
      if (mode === "live" && wallet && p.balance < amt) { msg.textContent = "Your wallet holds less than this amount."; msg.className = "m-msg err"; }
      else if (tooBig) { msg.textContent = "Live missions are capped at $" + p.maxLiveUsd + " on this server. Lower the amount."; msg.className = "m-msg err"; }
      $("st-2").className = amt > 0 ? "done" : "on";
    } catch (e) {
      $("pv").innerHTML = '<div class="pv-empty" style="color:var(--red)">' + esc(e.message) + "</div>";
      $("f-deploy").disabled = true;
    }
  }

  async function deploy() {
    var msg = $("f-msg"), btn = $("f-deploy");
    var body = { owner: wallet || "", mint: $("f-mint").value.trim(), amount: Number($("f-amt").value), hours: Number($("f-hours").value), maxImpactPct: Number($("f-imp").value), stopDropPct: Number($("f-stop").value) };
    btn.disabled = true; msg.className = "m-msg"; $("st-3").className = "on";
    try {
      if (mode === "live") {
        if (!wallet) { msg.textContent = ""; $("st-3").className = ""; await connect(); return; }
        await ensureConnected();
        body.owner = wallet;
        msg.textContent = "Building deposit transaction…";
        var d = await api("/api/mission/deposit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        msg.textContent = "Approve the deposit in your wallet…";
        var sig;
        try { sig = await signAndSend(d.transaction); }
        catch (err) { api("/api/mission/cancel-pending", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ missionId: d.missionId }) }).catch(function () {}); throw err; }
        msg.textContent = "Deposit sent. Verifying onchain…";
        await api("/api/mission/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ missionId: d.missionId, signature: sig }) });
      } else {
        msg.textContent = "Deploying Kage…";
        await api("/api/mission/deploy-sim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      }
      $("st-3").className = "done";
      msg.textContent = "Kage deployed. Mission running."; msg.className = "m-msg ok";
      setTimeout(function () { close(); location.reload(); }, 900);
    } catch (e) {
      msg.textContent = e.message; msg.className = "m-msg err"; btn.disabled = false;
    }
  }

  // ---------- owner controls (same verified path as the Blink) ----------
  async function control(cmd) {
    var m = $("ctl-msg");
    try {
      await ensureConnected();
      m.textContent = "Building transaction…";
      var r = await api("/api/actions/control?cmd=" + cmd, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: wallet }) });
      m.textContent = "Approve in your wallet…";
      var sig = await signAndSend(r.transaction);
      m.textContent = "Verifying signature onchain…";
      var done = await api(r.links.next.href, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: wallet, signature: sig }) });
      m.textContent = done.description || "Done.";
    } catch (e) { m.textContent = e.message; }
  }

  function addControls() {
    var dial = $("dial");
    if (!dial || $("ctl")) return;
    var box = document.createElement("div");
    box.innerHTML = '<div class="ctl" id="ctl"><button data-c="pause">Pause</button><button data-c="resume">Resume</button><button class="abort" data-c="cancel">Abort</button></div><div class="ctl-msg" id="ctl-msg">Owner wallet signs. Verified onchain.</div>';
    dial.parentNode.insertBefore(box, dial);
    // dial.to is offline: copy the standard solana-action: link instead
    dial.textContent = "Copy Blink URL";
    dial.removeAttribute("target");
    dial.onclick = function (e) {
      e.preventDefault();
      var url = "solana-action:" + document.getElementById("blinkurl").textContent.trim();
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () {
        dial.textContent = "Copied ✓";
        setTimeout(function () { dial.textContent = "Copy Blink URL"; }, 1500);
      }).catch(function () { prompt("Copy this Blink URL:", url); });
    };
    var note = document.createElement("div");
    note.className = "ctl-msg";
    note.textContent = "Works in any Blink-enabled wallet or app. (dial.to is currently offline.)";
    dial.parentNode.insertBefore(note, dial.nextSibling);
    box.querySelectorAll("button").forEach(function (b) { b.onclick = function () { control(b.dataset.c); }; });
  }

  function addHeader() {
    var chips = document.querySelector(".chips");
    if (!chips || $("btn-new")) return;
    var w = document.createElement("button"); w.className = "hbtn wallet"; w.id = "btn-wallet"; w.textContent = "Connect"; w.onclick = connect;
    var n = document.createElement("button"); n.className = "hbtn solid"; n.id = "btn-new"; n.textContent = "＋ New Mission"; n.onclick = open;
    chips.insertBefore(n, chips.firstChild);
    chips.insertBefore(w, chips.firstChild);
  }

  function rename() {
    document.querySelectorAll(".label").forEach(function (l) {
      if (l.textContent === "Exit progress") l.textContent = "Mission progress";
      if (l.textContent === "Exit plan") l.textContent = "Mission";
      if (l.textContent === "Owner control · Blink") l.textContent = "Mission control";
    });
    document.querySelectorAll(".sub").forEach(function (el) {
      if (el.textContent.indexOf("Pause, resume or cancel") === 0) el.textContent = "Pause, resume or abort from any Blink-enabled wallet. Only the owner's signature changes state, verified onchain.";
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    addHeader(); buildModal(); addControls(); rename(); paintWallet();
    var p = provider();
    if (p && p.connect) p.connect({ onlyIfTrusted: true }).then(function (r) { var pk = (r && r.publicKey) || p.publicKey; if (pk) { wallet = pk.toString(); paintWallet(); } }).catch(function () {});
    if (location.hash === "#new") open();
  });
})();
