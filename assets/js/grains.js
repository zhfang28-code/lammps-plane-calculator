// Rows of each seed frame are the seed X/Y/Z axes in common crystal coordinates.
(() => {
  const axes = ["X", "Y", "Z"];
  const radians = Math.PI / 180;
  const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;
  const sqrt3 = Math.sqrt(3);

  function parseAxis(text) {
    const value = text.trim().replace(/[−–]/g, "-").replace(/，/g, ",");
    if (!value) return null;
    const plane = value.startsWith("(");
    const raw = value.replace(/^\[([^\[\]]+)\]$/, "$1").replace(/^\(([^()]+)\)$/, "$1").trim();
    const parts = /^(?:[+-]?\d){3,4}$/.test(raw) ? raw.match(/[+-]?\d/g) : raw.split(/[\s,]+/);
    if (![3,4].includes(parts.length) || !parts.every(part => numberPattern.test(part))) {
      throw new Error("请输入三个笛卡尔分量或四个六方指数。");
    }
    let vector = parts.map(Number);
    const hex = vector.length === 4;
    if (hex) {
      const [u,v,t,w] = vector;
      if (!vector.every(Number.isSafeInteger) || u+v+t !== 0) {
        throw new Error("六方四指数须为整数，前三项之和应为 0。");
      }
      const a = Number($("grainA").value);
      const c = Number($("grainC").value);
      if (!(a > 0 && c > 0)) throw new Error("请填写正数晶格常数 a 和 c。");
      // Reciprocal basis for (hkil), direct basis for [uvtw].
      vector = plane ? [u,(u+2*v)/sqrt3,w*a/c] : [1.5*u,sqrt3*(u+2*v)/2,w*c/a];
    }
    if (!Number.isFinite(norm(vector)) || norm(vector) < EPS) throw new Error("方向向量须为有限非零向量。");
    return {unit:normalized(vector), hex};
  }

  function directionIndices(unit, hex) {
    const [x,y,z] = unit;
    const u = 2*x/3;
    const v = y/sqrt3 - x/3;
    const indices = hex ? [u,v,-u-v,z*Number($("grainA").value)/Number($("grainC").value)] : unit;
    const largest = Math.max(...indices.map(Math.abs));
    for (let i=1; i<=24; i++) {
      const candidate = scale(indices,i/largest);
      if (candidate.every(value => Math.abs(value-Math.round(value)) < 1e-7)) {
        return "["+candidate.map(Math.round).join(" ")+"]";
      }
    }
    return "";
  }

  function seedFrame(prefix) {
    const info = $(prefix+"Info");
    const inputs = axes.map(axis => $(prefix+axis));
    inputs.forEach(input => { input.placeholder = "自动计算"; });
    try {
      const directions = inputs.map((input,i) => {
        try { return parseAxis(input.value); }
        catch (error) { throw new Error(axes[i]+" 轴："+error.message); }
      });
      if (directions.filter(Boolean).length < 2) {
        info.dataset.state = "";
        info.textContent = "请填写任意两个方向。";
        return null;
      }
      const frame = directions.map(direction => direction?.unit);
      const missing = frame.findIndex(axis => !axis);
      // Cyclic order also handles the missing Y axis: Y = Z × X.
      const k = missing < 0 ? 2 : missing;
      const i = (k+1)%3, j = (k+2)%3;
      if (Math.abs(dot(frame[i],frame[j])) > 1e-5) {
        throw new Error(axes[i]+" 和 "+axes[j]+" 轴须互相垂直，请检查指数或晶面括号。");
      }
      const derived = normalized(cross(frame[i],frame[j]));
      if (missing < 0 && norm(sub(derived,frame[k])) > 2e-5) {
        throw new Error("三个方向须构成右手正交系，请检查 Z 轴或将其留空。");
      }
      frame[k] = derived;
      frame[j] = normalized(cross(derived,frame[i]));
      info.dataset.state = "valid";
      if (missing < 0) {
        info.textContent = "三个方向满足右手正交关系。";
      } else {
        const indices = directionIndices(derived,directions.some(direction => direction?.hex));
        if (indices) inputs[k].placeholder = indices;
        info.textContent = "自动补齐 "+axes[k]+(indices ? " "+indices : "")+"，单位向量 "+vectorText(derived,9);
      }
      return frame;
    } catch (error) {
      info.dataset.state = "error";
      info.textContent = error.message;
      return null;
    }
  }

  const transpose = matrix => matrix[0].map((_,col) => matrix.map(row => row[col]));
  function multiply(left,right) {
    const columns = transpose(right);
    return left.map(row => columns.map(column => dot(row,column)));
  }

  function rotation(angles) {
    // Atomsk node angles apply active rotations Rz * Ry * Rx to column vectors.
    const [x,y,z] = angles.map(angle => (angle%360)*radians);
    const cx=Math.cos(x), sx=Math.sin(x), cy=Math.cos(y), sy=Math.sin(y);
    const cz=Math.cos(z), sz=Math.sin(z);
    return [
      [cz*cy, cz*sy*sx-sz*cx, cz*sy*cx+sz*sx],
      [sz*cy, sz*sy*sx+cz*cx, sz*sy*cx-cz*sx],
      [-sy, cy*sx, cy*cx]
    ];
  }

  function nodeAngles(matrix) {
    const [r0,r1,r2] = matrix;
    const cosY = Math.hypot(r0[0],r1[0]);
    const y = Math.atan2(-r2[0],cosY);
    // At ±90° only a combination of X and Z is identifiable. Fix X at zero.
    const x = cosY < 1e-10 ? 0 : Math.atan2(r2[1],r2[2]);
    const z = cosY < 1e-10 ? Math.atan2(-r0[1],r1[1]) : Math.atan2(r1[0],r0[0]);
    return [x,y,z].map(angle => Number((angle/radians).toFixed(10)));
  }

  function matrixError(a,b) {
    return Math.max(...a.map((row,i) => norm(sub(row,b[i]))));
  }

  const numeric = token => numberPattern.test(token) && Number.isFinite(Number(token));
  function parseSeeds(source) {
    const nodes = [];
    const lines = source.split(/(\r\n|\r|\n)/);
    let randomCount = 0;
    let box = null;
    let format;
    for (let index=0; index<lines.length; index+=2) {
      const line = lines[index];
      const body = line.split(/[#!]/,1)[0];
      const tokens = [...body.matchAll(/\S+/g)];
      if (!tokens.length) continue;
      const atLine = "第 "+(index/2+1)+" 行：";
      const keyword = tokens[0][0].toLowerCase();
      if (keyword === "box") {
        if (tokens.length !== 4 || !tokens.slice(1).every(token => numeric(token[0]))) {
          throw new Error(atLine+"box 需要三个盒子尺寸。");
        }
        box = tokens.slice(1).map(token => token[0]);
        continue;
      }
      if (keyword === "random" || keyword === "lattice") {
        throw new Error(atLine+"需要逐个晶粒的实际位置与角度，请导入 Atomsk 生成的 *_param.txt。");
      }
      const explicit = keyword === "node";
      if (!explicit && !numeric(keyword)) throw new Error(atLine+"无法识别，请使用 node x y z θx θy θz 格式。");
      if (format !== undefined && format !== explicit) throw new Error(atLine+"请统一使用带 node 的行或纯六列数据。");
      format = explicit;
      if (explicit) tokens.shift();
      const positions = tokens.slice(0,3).map(token => token[0]);
      if (positions.length !== 3 || !positions.every(value => numeric(value) || /^(?:[+-]?(?:\d+\.?\d*|\.\d+)\*)?box(?:[+-]\d+\.?\d*)?$/i.test(value))) {
        throw new Error(atLine+"请检查晶粒的 X、Y、Z 位置。");
      }
      const random = tokens.length === 4 && tokens[3][0].toLowerCase() === "random";
      if (random) randomCount++;
      const angles = tokens.slice(3).map(token => token[0].replace(/°$/,""));
      if (!random && (angles.length !== 3 || !angles.every(numeric))) {
        throw new Error(atLine+"每个晶粒需要三个数值旋转角（度）。");
      }
      nodes.push({index,positions,angles:random ? null : angles,fields:tokens.slice(3)});
    }
    if (!nodes.length) throw new Error("未找到晶粒，请检查 TXT 中的 node 行。");
    return {lines,nodes,box,randomCount};
  }

  function convertSeeds(parsed,oldFrame,newFrame) {
    // Rnew Qnew = Rold Qold preserves the final orientation of every grain.
    const correction = multiply(oldFrame,transpose(newFrame));
    const identical = matrixError(oldFrame,newFrame) < 1e-13;
    const lines = parsed.lines.slice();
    const preview = [];
    parsed.nodes.forEach((node,i) => {
      const original = rotation(node.angles.map(Number));
      const target = multiply(original,correction);
      const angles = identical ? node.angles : nodeAngles(target);
      if (!(matrixError(rotation(angles.map(Number)),target) < 1e-8)) {
        throw new Error("第 "+(node.index/2+1)+" 行的旋转矩阵复核失败，请检查角度与取向。");
      }
      if (i < 100) preview.push(angles);
      if (identical) return;
      let line = lines[node.index];
      for (let j=2; j>=0; j--) {
        const field = node.fields[j];
        const value = Number(angles[j]).toFixed(10);
        const end = field.index + field[0].replace(/°$/,"").length;
        line = line.slice(0,field.index)+value+line.slice(end);
      }
      lines[node.index] = line;
    });
    return {text:lines.join(""),preview};
  }

  function showPreview(nodes,angles) {
    const rows = document.createDocumentFragment();
    nodes.slice(0,100).forEach((node,i) => {
      const row = document.createElement("tr");
      const values = [String(i+1),node.positions.join("\n"),node.angles?.join("\n") || "random",angles?.[i].join("\n") || "—"];
      values.forEach(value => {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.appendChild(cell);
      });
      rows.appendChild(row);
    });
    $("grainRows").replaceChildren(rows);
    $("grainCount").textContent = nodes.length > 100 ? "预览前 100 个晶粒，共 "+nodes.length+" 个。下载包含全部晶粒。" : "共 "+nodes.length+" 个晶粒。";
    $("grainPreview").hidden = false;
  }

  let parsed = null;
  let output = "";
  let filename = "grains";
  let readVersion = 0;

  function recalculate() {
    output = "";
    $("grainDownload").disabled = true;
    $("grainOutputPanel").hidden = true;
    $("grainOutput").textContent = "";
    $("grainPreview").hidden = true;
    clearMessage("grainStatus");
    const oldFrame = seedFrame("grainOld");
    const newFrame = seedFrame("grainNew");
    if (!parsed) {
      const info = $("grainFileInfo");
      if (info.dataset.state === "error") showMessage("grainStatus",info.textContent);
      else showMessage("grainStatus","导入或粘贴 TXT 后，这里会显示每个晶粒的位置和原旋转角。","warn");
      return;
    }
    if (parsed.randomCount || !oldFrame || !newFrame) {
      showPreview(parsed.nodes);
      const message = parsed.randomCount
        ? parsed.randomCount+" 个晶粒的角度为 random。请导入生成原模型时保存的 *_param.txt，读取实际旋转角。"
        : "请在原种子和新种子中各填写至少两个正交方向。";
      showMessage("grainStatus",message,"warn");
      return;
    }
    try {
      const result = convertSeeds(parsed,oldFrame,newFrame);
      showPreview(parsed.nodes,result.preview);
      output = result.text;
      $("grainOutput").textContent = output;
      $("grainOutputPanel").hidden = false;
      $("grainDownload").disabled = false;
      showMessage("grainStatus","已换算 "+parsed.nodes.length+" 个晶粒，全部通过旋转矩阵复核。","ok");
    } catch (error) {
      showMessage("grainStatus",error.message);
    }
  }

  function loadText(text) {
    parsed = null;
    const info = $("grainFileInfo");
    info.dataset.state = "";
    info.textContent = "";
    try {
      if (text.trim()) {
        parsed = parseSeeds(text);
        info.dataset.state = "valid";
        info.textContent = "已识别 "+parsed.nodes.length+" 个晶粒"+(parsed.box ? "，盒子 "+parsed.box.join(" × ") : "")+"。";
      }
    } catch (error) {
      info.dataset.state = "error";
      info.textContent = error.message;
    }
    recalculate();
  }

  $("grainFile").addEventListener("change",async event => {
    const file = event.target.files[0];
    if (!file) return;
    const version = ++readVersion;
    filename = file.name.replace(/\.txt$/i,"");
    $("grainText").value = "";
    loadText("");
    $("grainFileInfo").textContent = "正在读取…";
    try {
      const data = await file.arrayBuffer();
      if (version !== readVersion) return;
      const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(data);
      $("grainText").value = text;
      if (text.trim()) loadText(text);
      else {
        $("grainFileInfo").dataset.state = "error";
        $("grainFileInfo").textContent = "所选文件为空，请选择包含晶粒位置与旋转角的 TXT。";
        recalculate();
      }
    } catch {
      if (version !== readVersion) return;
      $("grainFileInfo").dataset.state = "error";
      $("grainFileInfo").textContent = "读取失败，请使用 UTF-8 文本或直接粘贴内容。";
      recalculate();
    }
  });

  $("grainText").addEventListener("input",event => {
    readVersion++;
    $("grainFile").value = "";
    loadText(event.target.value);
  });
  const preset = $("grainPreset");
  function applyPreset() {
    if (!preset.value) return;
    // Parentheses denote a reciprocal-lattice normal. Z is derived as X × Y.
    $("grainNewX").value = preset.value;
    $("grainNewY").value = $("grainNewY").defaultValue;
    $("grainNewZ").value = "";
  }
  preset.addEventListener("change",() => {
    applyPreset();
    recalculate();
  });
  document.querySelectorAll("#grains .grain-axes input, #grainA, #grainC").forEach(input => {
    input.addEventListener("input",() => {
      if (input.closest("#grainNew")) preset.value = "";
      recalculate();
    });
  });
  $("grainCalculate").addEventListener("click",recalculate);
  $("grainReset").addEventListener("click",() => {
    for (const axis of axes) {
      const input = $("grainOld"+axis);
      input.value = input.defaultValue;
    }
    preset.selectedIndex = 0;
    applyPreset();
    recalculate();
  });
  $("grainDownload").addEventListener("click",() => {
    if (!output) return;
    const url = URL.createObjectURL(new Blob([output],{type:"text/plain;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename+"_reoriented.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),30000);
  });
  applyPreset();
  loadText($("grainText").value);
})();
