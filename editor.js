/*
 * SSX 3 save editor widget: shared by editor.html and by the Xbox
 * save editor section at the bottom of index.html, so both pages run
 * the one implementation. Every .editor-root element on the page is
 * mounted on load. All conversion and editing goes through
 * converter.js (window.SSX3Converter); this file is only the UI.
 *
 * Accepted inputs, detected by content, not by file name:
 *   - an Xbox save zip exactly as the converter produces it
 *     (UDATA/4541003c/<save id>/Data.ssx plus the meta and image
 *     files), stored or deflated entries alike;
 *   - a bare Data.ssx (the career save, 39,797 bytes);
 *   - a GameCube career save (.gci), exported through the converter
 *     as before.
 * Xbox inputs are edited in place on the Xbox records and re-signed
 * by the converter code; the export is a zip of the same shape as
 * the input, with SaveMeta.xbx and SaveImage.xbx carried over
 * unchanged for zip inputs.
 *
 * No em dashes in this file by project rule; plain hyphens only.
 */
(function () {
  'use strict';

  var C = window.SSX3Converter;
  var NAMES = C.constants.ATTRIBUTE_NAMES;
  var MIN = C.constants.ATTRIBUTE_MIN_BYTE;   // 5  = 1.0
  var MAX = C.constants.ATTRIBUTE_MAX_BYTE;   // 55 = 11.0
  var DATA_SS_FILE_SIZE = C.constants.DATA_SS_FILE_SIZE;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(stored) { return (stored / 5).toFixed(1); }

  // Inflate one deflated zip entry in the browser. Returns a promise
  // of a Uint8Array, or null when this browser cannot inflate.
  function inflateEntry(entry) {
    if (typeof DecompressionStream === 'undefined') return null;
    var stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }

  function mount(root) {
    var drop = root.querySelector('.editor-drop');
    var fileInput = root.querySelector('.editor-file');
    var status = root.querySelector('.editor-status');
    var ridersDiv = root.querySelector('.editor-riders');
    var exportBtn = root.querySelector('.editor-export');
    var maxAllBtn = root.querySelector('.editor-maxall');
    var resetAllBtn = root.querySelector('.editor-resetall');

    var loaded = null;   // { kind, bytes, info, files, dataSsxPath, dataSsx }
    var original = null; // riders info for the loaded file
    var sliders = [];    // sliders[r] = [7 range inputs] or null

    function setStatus(html) { status.innerHTML = html; }

    function currentEdits() {
      var edits = [];
      for (var r = 0; r < sliders.length; r++) {
        if (!sliders[r]) { edits.push(null); continue; }
        var vals = [];
        for (var i = 0; i < 7; i++) vals.push(Number(sliders[r][i].value));
        edits.push(vals);
      }
      return edits;
    }

    function refreshButtons() {
      var on = !!loaded;
      exportBtn.disabled = !on;
      maxAllBtn.disabled = !on;
      resetAllBtn.disabled = !on;
    }

    function setRider(r, value) {
      if (!sliders[r]) return;
      for (var i = 0; i < 7; i++) {
        var v = value === null ? original.riders[r].attributes[i] : value;
        sliders[r][i].value = v;
        sliders[r][i].dispatchEvent(new Event('input'));
      }
    }

    function renderRiders(info) {
      ridersDiv.innerHTML = '';
      sliders = [];
      info.riders.forEach(function (rider) {
        var fs = document.createElement('fieldset');
        fs.className = 'rider' + (rider.editable ? '' : ' unused');
        var legend = document.createElement('legend');
        legend.textContent = 'Rider ' + (rider.index + 1);
        fs.appendChild(legend);

        var head = document.createElement('div');
        head.className = 'rider-head';
        var tag = document.createElement('span');
        tag.className = 'tag';
        if (!rider.editable) {
          tag.textContent = 'Unused slot, not editable';
        } else if (rider.index === 0) {
          tag.textContent = 'Profile record (' + info.profileName + ')';
        } else {
          tag.textContent = 'Record ' + (rider.index + 1) + ' of ' + info.riders.length;
        }
        head.appendChild(tag);
        if (rider.editable) {
          var btns = document.createElement('span');
          var maxBtn = document.createElement('button');
          maxBtn.className = 'small';
          maxBtn.textContent = 'Max this rider';
          maxBtn.addEventListener('click', function () { setRider(rider.index, MAX); });
          var resetBtn = document.createElement('button');
          resetBtn.className = 'small';
          resetBtn.textContent = 'Reset';
          resetBtn.addEventListener('click', function () { setRider(rider.index, null); });
          btns.appendChild(maxBtn);
          btns.appendChild(document.createTextNode(' '));
          btns.appendChild(resetBtn);
          head.appendChild(btns);
        }
        fs.appendChild(head);

        if (rider.editable) {
          var inputs = [];
          rider.attributes.forEach(function (stored, i) {
            var row = document.createElement('div');
            row.className = 'attr';
            var label = document.createElement('label');
            label.textContent = NAMES[i];
            var input = document.createElement('input');
            input.type = 'range';
            input.min = MIN; input.max = MAX; input.step = 1;
            input.value = stored;
            var out = document.createElement('output');
            out.textContent = fmt(stored);
            input.addEventListener('input', function () { out.textContent = fmt(Number(input.value)); });
            row.appendChild(label);
            row.appendChild(input);
            row.appendChild(out);
            fs.appendChild(row);
            inputs.push(input);
          });
          sliders[rider.index] = inputs;
        } else {
          sliders[rider.index] = null;
        }
        ridersDiv.appendChild(fs);
      });
    }

    function showLoaded(kindLine, info) {
      var lines = [];
      lines.push('<span class="ok">' + kindLine + '</span>');
      lines.push('Profile name: ' + escapeHtml(info.profileName) +
        '. Adjust the sliders, then export. Records with no rider are left alone.');
      (info.warnings || []).forEach(function (w) {
        lines.push('<span class="note">Note: ' + escapeHtml(w) + '</span>');
      });
      setStatus(lines.join('\n'));
    }

    // Turn dropped bytes into a loaded save. Returns a promise;
    // throws (rejects) with a human readable message on bad input.
    function processBytes(bytes) {
      // Zip: "PK\x03\x04".
      if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B &&
          bytes[2] === 0x03 && bytes[3] === 0x04) {
        var entries = C.readZipEntries(bytes);
        var jobs = entries.map(function (e) {
          if (e.method === 0) return Promise.resolve({ path: e.name, data: e.data });
          var p = inflateEntry(e);
          if (!p) {
            // No browser inflater: surface the reader's clear message.
            try { C.zipEntryBytes(e); } catch (err) { return Promise.reject(err); }
          }
          return p.then(function (data) { return { path: e.name, data: data }; });
        });
        return Promise.all(jobs).then(function (files) {
          var save = C.parseXboxSaveFiles(files);
          loaded = {
            kind: 'xbox-zip', bytes: bytes, files: save.files,
            dataSsxPath: save.dataSsxPath, dataSsx: save.dataSsx
          };
          original = { profileName: save.profileName, warnings: save.warnings, riders: C.getXboxRiders(save.dataSsx).riders };
          renderRiders(original);
          showLoaded('Valid SSX 3 Xbox career save (UDATA zip).', original);
          refreshButtons();
        });
      }
      // Bare Data.ssx: exactly the career save size.
      if (bytes.length === DATA_SS_FILE_SIZE) {
        var info = C.getXboxRiders(bytes);
        loaded = { kind: 'xbox-data', bytes: bytes, files: [{ path: 'Data.ssx', data: bytes }], dataSsxPath: 'Data.ssx', dataSsx: bytes };
        original = info;
        renderRiders(info);
        showLoaded('Valid SSX 3 Xbox career save (Data.ssx).', info);
        refreshButtons();
        return Promise.resolve();
      }
      // GameCube .gci, as before.
      var gcInfo = C.getRiders(bytes);
      loaded = { kind: 'gci', bytes: bytes };
      original = gcInfo;
      renderRiders(gcInfo);
      showLoaded('Valid SSX 3 GameCube career save.', gcInfo);
      refreshButtons();
      return Promise.resolve();
    }

    function handleFile(file) {
      loaded = null;
      original = null;
      sliders = [];
      ridersDiv.innerHTML = '';
      refreshButtons();
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var bytes = new Uint8Array(reader.result);
        Promise.resolve().then(function () { return processBytes(bytes); }).catch(function (err) {
          loaded = null;
          original = null;
          ridersDiv.innerHTML = '';
          refreshButtons();
          setStatus('<span class="err">' + escapeHtml(err.message) + '</span>');
        });
      };
      reader.onerror = function () {
        setStatus('<span class="err">Could not read that file.</span>');
      };
      reader.readAsArrayBuffer(file);
    }

    drop.addEventListener('click', function () { fileInput.click(); });
    drop.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
    });
    fileInput.addEventListener('change', function () { handleFile(fileInput.files[0]); });
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      handleFile(file);
    });

    maxAllBtn.addEventListener('click', function () {
      for (var r = 0; r < sliders.length; r++) setRider(r, MAX);
    });
    resetAllBtn.addEventListener('click', function () {
      for (var r = 0; r < sliders.length; r++) setRider(r, null);
    });

    exportBtn.addEventListener('click', function () {
      if (!loaded) return;
      var edits = currentEdits();
      var files, note;
      if (loaded.kind === 'gci') {
        var info = C.buildXboxSave(loaded.bytes, { attributeValues: edits });
        files = info.files;
        note = 'Unzip it and copy the UDATA folder into your port or recomp save location.';
      } else {
        var applied = C.applyXboxAttributeValues(loaded.dataSsx, edits);
        files = C.replaceFileData(loaded.files, loaded.dataSsxPath, applied.dataSsx);
        if (loaded.kind === 'xbox-zip') {
          note = 'Unzip it and copy the UDATA folder into your port or recomp save location. The meta and image files are carried over unchanged; only Data.ssx was edited and re-signed.';
        } else {
          var saveId = C.xapiSaveId(C.saveNameFor(original.profileName));
          note = 'The zip contains the edited Data.ssx. Drop it into your save folder UDATA/4541003c/' + saveId + '/ in place of the old Data.ssx.';
        }
      }
      var zip = C.makeZip(files);
      var blob = new Blob([zip], { type: 'application/zip' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'ssx3-xbox-save-edited.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      setStatus('<span class="ok">Downloaded ssx3-xbox-save-edited.zip.</span> ' + note + ' Keep your backup until the save has loaded in the game.');
    });
  }

  function init() {
    var roots = document.querySelectorAll('.editor-root');
    for (var i = 0; i < roots.length; i++) mount(roots[i]);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
