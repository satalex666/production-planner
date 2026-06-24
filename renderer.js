const { ipcRenderer } = require('electron');
const { planProduction } = require('./planner.js');

// ---- Глобальные переменные ----
let recipes = [];
let editingIndex = -1;
let expandedState = {};
let currentView = 'text';
let lastPlanData = null;
let graphData = null;
let highlightedNodeId = null;
let crossedNodes = new Set();
let highlightedLines = new Set();

// ---- Нормализация ----
function normalizeString(str) {
  if (!str) return '';
  return str.trim().split(/\s+/).map(word => {
    if (word.length === 0) return word;
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }).join(' ');
}

function normalizeRecipe(recipe) {
  if (!recipe) return recipe;
  return {
    ...recipe,
    name: normalizeString(recipe.name),
    building: normalizeString(recipe.building),
    inputs: recipe.inputs.map(inp => ({
      ...inp,
      resource: normalizeString(inp.resource)
    })),
    outputs: recipe.outputs.map(out => ({
      ...out,
      resource: normalizeString(out.resource)
    }))
  };
}

function hasChangesAfterNormalization(oldRecipes, newRecipes) {
  return JSON.stringify(oldRecipes) !== JSON.stringify(newRecipes);
}

// ---- Источники для дропдаунов ----
function getResourceOptions() {
  const set = new Set();
  recipes.forEach(rec => {
    rec.inputs.forEach(inp => set.add(inp.resource));
    rec.outputs.forEach(out => set.add(out.resource));
  });
  return Array.from(set).sort((a,b) => a.localeCompare(b));
}

function getRecipeNameOptions() {
  const set = new Set();
  recipes.forEach(rec => set.add(rec.name));
  return Array.from(set).sort((a,b) => a.localeCompare(b));
}

function getBuildingOptions() {
  const set = new Set();
  recipes.forEach(rec => set.add(rec.building));
  return Array.from(set).sort((a,b) => a.localeCompare(b));
}

// ---- Кастомный дропдаун ----
const dropdownInstances = [];

function initCustomDropdown(inputElement, optionsGetter) {
  if (inputElement.dataset.dropdownInited) return;
  inputElement.dataset.dropdownInited = 'true';

  const wrapper = inputElement.closest('.dropdown-wrapper') || inputElement.parentElement;
  const list = document.createElement('div');
  list.className = 'dropdown-list';
  wrapper.style.position = 'relative';
  wrapper.appendChild(list);

  let hideTimeout = null;
  let isMouseDownOnOption = false;

  function showList(filter = '') {
    const options = optionsGetter();
    const filtered = options.filter(opt => 
      opt.toLowerCase().includes(filter.toLowerCase())
    );
    if (filtered.length === 0) {
      list.style.display = 'none';
      return;
    }
    list.innerHTML = '';
    filtered.forEach(opt => {
      const div = document.createElement('div');
      div.className = 'option';
      div.textContent = opt;
      div.addEventListener('mousedown', function(e) {
        e.preventDefault();
        isMouseDownOnOption = true;
        inputElement.value = opt;
        inputElement.dispatchEvent(new Event('input'));
        list.style.display = 'none';
        setTimeout(() => { isMouseDownOnOption = false; }, 10);
      });
      list.appendChild(div);
    });
    list.style.display = 'block';
  }

  function hideList() {
    if (hideTimeout) clearTimeout(hideTimeout);
    hideTimeout = setTimeout(() => {
      if (!isMouseDownOnOption) {
        list.style.display = 'none';
      }
      hideTimeout = null;
    }, 150);
  }

  inputElement.addEventListener('focus', function() { showList(this.value); });
  inputElement.addEventListener('input', function() { showList(this.value); });
  inputElement.addEventListener('blur', function() { hideList(); });

  document.addEventListener('click', function(e) {
    if (!wrapper.contains(e.target)) {
      list.style.display = 'none';
    }
  });

  dropdownInstances.push({
    input: inputElement,
    optionsGetter: optionsGetter,
    list: list,
    refresh: function() {
      if (inputElement === document.activeElement) {
        showList(inputElement.value);
      }
    }
  });
}

function refreshAllDropdowns() {
  dropdownInstances.forEach(inst => {
    if (inst.list) {
      if (inst.input === document.activeElement) {
        inst.refresh();
      } else {
        inst.list.style.display = 'none';
      }
    }
  });
}

function initStaticDropdowns() {
  const recipeNameInput = document.getElementById('recipeName');
  const buildingNameInput = document.getElementById('buildingName');
  const targetResourceInput = document.getElementById('targetResource');

  if (recipeNameInput) initCustomDropdown(recipeNameInput, getRecipeNameOptions);
  if (buildingNameInput) initCustomDropdown(buildingNameInput, getBuildingOptions);
  if (targetResourceInput) initCustomDropdown(targetResourceInput, getResourceOptions);
}

function initResourceDropdowns(containerSelector) {
  document.querySelectorAll(containerSelector + ' .in-res, ' + containerSelector + ' .out-res').forEach(input => {
    initCustomDropdown(input, getResourceOptions);
  });
}

// ---- Загрузка рецептов ----
ipcRenderer.invoke('load-recipes').then(data => {
  const normalized = data.map(normalizeRecipe);
  if (hasChangesAfterNormalization(data, normalized)) {
    ipcRenderer.invoke('save-recipes', normalized).then(() => {
      console.log('✅ Данные нормализованы и сохранены.');
    });
    recipes = normalized;
  } else {
    recipes = normalized;
  }
  renderRecipeList();
  initStaticDropdowns();
  initResourceDropdowns('#add');
  attachBlurHandlers();
  initAutoFillFromOutput();
  addTargetRow();
  setView('text');
}).catch(err => console.error('Ошибка загрузки:', err));

function attachBlurHandlers() {
  const nameInput = document.getElementById('recipeName');
  const buildingInput = document.getElementById('buildingName');
  if (nameInput) {
    nameInput.addEventListener('blur', function() {
      this.value = normalizeString(this.value);
    });
  }
  if (buildingInput) {
    buildingInput.addEventListener('blur', function() {
      this.value = normalizeString(this.value);
    });
  }
  document.querySelectorAll('.in-res, .out-res').forEach(input => {
    input.addEventListener('blur', function() {
      this.value = normalizeString(this.value);
    });
  });
}

document.querySelectorAll('.tablink').forEach(btn => {
  btn.addEventListener('click', function() {
    const tabId = this.dataset.tab;
    document.querySelectorAll('.tabcontent').forEach(el => el.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    document.querySelectorAll('.tablink').forEach(b => b.classList.remove('active'));
    this.classList.add('active');
    if (tabId === 'list') renderRecipeList();
    if (tabId === 'plan') refreshAllDropdowns();
  });
});

// ---- Список рецептов ----
function renderRecipeList() {
  const container = document.getElementById('recipeList');
  if (!recipes.length) {
    container.innerHTML = '<p>Нет сохранённых рецептов.</p>';
    return;
  }

  const groups = {};
  recipes.forEach((rec, idx) => {
    const building = rec.building || 'Без здания';
    if (!groups[building]) groups[building] = [];
    groups[building].push({ ...rec, index: idx });
  });

  let html = '';
  for (const [building, recs] of Object.entries(groups)) {
    recs.sort((a, b) => a.name.localeCompare(b.name));

    html += `<div class="building-group"><h3 class="building-title">🏗️ ${building}</h3>`;
    recs.forEach(rec => {
      const isExpanded = expandedState[rec.id] || false;
      const expandIcon = isExpanded ? '▼' : '▶';
      const inputsShort = rec.inputs.map(i => `${i.resource}(${i.rate})`).join(' ');
      const outputsShort = rec.outputs.map(o => `${o.resource}(${o.rate})`).join(' ');
      const summary = `${inputsShort ? '← ' + inputsShort : ''} ${outputsShort ? '→ ' + outputsShort : ''}`.trim();

      html += `
        <div class="recipe-item" data-id="${rec.id}">
          <div class="recipe-header" data-id="${rec.id}">
            <span class="recipe-actions">
              <button class="editBtn" data-idx="${rec.index}">✏️</button>
              <button class="deleteBtn" data-idx="${rec.index}">🗑</button>
            </span>
            <span class="expand-icon">${expandIcon}</span>
            <span class="recipe-name"><strong>${rec.name}</strong></span>
            <span class="recipe-summary">${summary}</span>
          </div>
          <div class="recipe-details" style="display: ${isExpanded ? 'block' : 'none'};">
            <p><strong>Здание:</strong> ${rec.building}</p>
            <p><strong>Вход:</strong> ${rec.inputs.map(i => `${i.resource} (${i.rate}/мин)`).join(', ') || '—'}</p>
            <p><strong>Выход:</strong> ${rec.outputs.map(o => `${o.resource} (${o.rate}/мин)`).join(', ')}</p>
            <p><strong>Скорость одной машины:</strong> ${rec.rateOut} шт/мин</p>
            <p><strong>Энергопотребление:</strong> ${rec.energyPerMachine || 0} кВт/мин на машину</p>
          </div>
        </div>
      `;
    });
    html += `</div>`;
  }
  container.innerHTML = html;

  document.querySelectorAll('.recipe-header').forEach(header => {
    header.addEventListener('click', function(e) {
      if (e.target.closest('button')) return;
      const id = this.dataset.id;
      const details = this.parentElement.querySelector('.recipe-details');
      const icon = this.querySelector('.expand-icon');
      if (details.style.display === 'none' || details.style.display === '') {
        details.style.display = 'block';
        icon.textContent = '▼';
        expandedState[id] = true;
      } else {
        details.style.display = 'none';
        icon.textContent = '▶';
        expandedState[id] = false;
      }
    });
  });

  document.querySelectorAll('.editBtn').forEach(btn => {
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      const idx = parseInt(this.dataset.idx);
      editRecipe(idx);
    });
  });

  document.querySelectorAll('.deleteBtn').forEach(btn => {
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      const idx = parseInt(this.dataset.idx);
      if (confirm('Удалить рецепт?')) {
        const id = recipes[idx].id;
        delete expandedState[id];
        recipes.splice(idx, 1);
        saveRecipesAndRefresh();
      }
    });
  });
}

function editRecipe(index) {
  const rec = recipes[index];
  if (!rec) return;
  document.querySelectorAll('.tablink').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tabcontent').forEach(el => el.classList.remove('active'));
  document.getElementById('add').classList.add('active');
  document.querySelector('.tablink[data-tab="add"]').classList.add('active');

  document.getElementById('recipeName').value = rec.name;
  document.getElementById('buildingName').value = rec.building;
  document.getElementById('rateOut').value = rec.rateOut;
  document.getElementById('energyPerMachine').value = rec.energyPerMachine || 0;

  const inputsContainer = document.getElementById('inputsContainer');
  inputsContainer.innerHTML = '';
  if (rec.inputs.length === 0) {
    const div = document.createElement('div');
    div.className = 'input-group';
    div.innerHTML = `
      <label>Ресурс 1:</label>
      <div class="dropdown-wrapper"><input type="text" class="in-res" placeholder="название"></div>
      <label>шт/мин:</label>
      <input type="number" class="in-rate" placeholder="скорость" step="any" min="0">
    `;
    inputsContainer.appendChild(div);
  } else {
    rec.inputs.forEach((inp, i) => {
      const div = document.createElement('div');
      div.className = 'input-group';
      div.innerHTML = `
        <label>Ресурс ${i+1}:</label>
        <div class="dropdown-wrapper"><input type="text" class="in-res" value="${inp.resource}"></div>
        <label>шт/мин:</label>
        <input type="number" class="in-rate" value="${inp.rate}" step="any" min="0">
      `;
      inputsContainer.appendChild(div);
    });
  }

  const outputsContainer = document.getElementById('outputsContainer');
  outputsContainer.innerHTML = '';
  rec.outputs.forEach((out, i) => {
    const div = document.createElement('div');
    div.className = 'input-group';
    div.innerHTML = `
      <label>Ресурс ${i+1}:</label>
      <div class="dropdown-wrapper"><input type="text" class="out-res" value="${out.resource}"></div>
      <label>шт/мин:</label>
      <input type="number" class="out-rate" value="${out.rate}" step="any" min="0">
    `;
    outputsContainer.appendChild(div);
  });

  initResourceDropdowns('#add');
  attachBlurHandlers();

  editingIndex = index;
  const submitBtn = document.querySelector('#recipeForm button[type="submit"]');
  submitBtn.textContent = '🔄 Обновить рецепт';
  document.getElementById('addMessage').textContent = `✏️ Редактирование: "${rec.name}"`;
}

async function saveRecipesAndRefresh() {
  const result = await ipcRenderer.invoke('save-recipes', recipes);
  if (result.success) {
    renderRecipeList();
    refreshAllDropdowns();
    document.getElementById('addMessage').textContent = '✅ Сохранено!';
  } else {
    alert('Ошибка сохранения: ' + result.error);
  }
}

document.getElementById('recipeForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  let name = document.getElementById('recipeName').value.trim();
  let building = document.getElementById('buildingName').value.trim();
  const rateOut = parseFloat(document.getElementById('rateOut').value);
  const energyPerMachine = parseFloat(document.getElementById('energyPerMachine').value) || 0;

  name = normalizeString(name);
  building = normalizeString(building);

  if (!name || !building || isNaN(rateOut) || rateOut <= 0) {
    alert('Заполните все обязательные поля (название, здание, скорость > 0).');
    return;
  }

  const inputs = [];
  document.querySelectorAll('#inputsContainer .in-res').forEach((el, i) => {
    let res = el.value.trim();
    const rate = parseFloat(document.querySelectorAll('#inputsContainer .in-rate')[i].value);
    if (res && !isNaN(rate) && rate > 0) {
      res = normalizeString(res);
      inputs.push({ resource: res, rate: rate });
    }
  });

  const outputs = [];
  document.querySelectorAll('#outputsContainer .out-res').forEach((el, i) => {
    let res = el.value.trim();
    const rate = parseFloat(document.querySelectorAll('#outputsContainer .out-rate')[i].value);
    if (res && !isNaN(rate) && rate > 0) {
      res = normalizeString(res);
      outputs.push({ resource: res, rate: rate });
    }
  });

  if (outputs.length === 0) {
    alert('Добавьте хотя бы один выходной ресурс.');
    return;
  }

  const recipeData = {
    id: Date.now().toString(),
    name: name,
    building: building,
    inputs: inputs,
    outputs: outputs,
    rateOut: rateOut,
    energyPerMachine: energyPerMachine
  };

  if (editingIndex >= 0) {
    const oldId = recipes[editingIndex].id;
    recipes[editingIndex] = recipeData;
    if (expandedState[oldId] !== undefined) {
      expandedState[recipeData.id] = expandedState[oldId];
      delete expandedState[oldId];
    }
    editingIndex = -1;
    document.querySelector('#recipeForm button[type="submit"]').textContent = '💾 Сохранить рецепт';
    document.getElementById('addMessage').textContent = '✅ Рецепт обновлён!';
  } else {
    recipes.push(recipeData);
    expandedState[recipeData.id] = false;
    document.getElementById('addMessage').textContent = '✅ Рецепт добавлен!';
  }

  await saveRecipesAndRefresh();
  this.reset();
  const inputsContainer = document.getElementById('inputsContainer');
  inputsContainer.innerHTML = '';
  const divIn = document.createElement('div');
  divIn.className = 'input-group';
  divIn.innerHTML = `
    <label>Ресурс 1:</label>
    <div class="dropdown-wrapper"><input type="text" class="in-res" placeholder="название"></div>
    <label>шт/мин:</label>
    <input type="number" class="in-rate" placeholder="скорость" step="any" min="0">
  `;
  inputsContainer.appendChild(divIn);

  const outputsContainer = document.getElementById('outputsContainer');
  outputsContainer.innerHTML = '';
  const divOut = document.createElement('div');
  divOut.className = 'input-group';
  divOut.innerHTML = `
    <label>Ресурс 1:</label>
    <div class="dropdown-wrapper"><input type="text" class="out-res" placeholder="название"></div>
    <label>шт/мин:</label>
    <input type="number" class="out-rate" placeholder="скорость" step="any" min="0">
  `;
  outputsContainer.appendChild(divOut);

  initResourceDropdowns('#add');
  attachBlurHandlers();

  window.inputCounter = 1;
  window.outputCounter = 1;
});

let inputCounter = 1, outputCounter = 1;
window.inputCounter = inputCounter;
window.outputCounter = outputCounter;

document.getElementById('addInputBtn').addEventListener('click', function() {
  const container = document.getElementById('inputsContainer');
  if (container.children.length >= 8) {
    alert('Максимум 8 входов.');
    return;
  }
  inputCounter++;
  const div = document.createElement('div');
  div.className = 'input-group';
  div.innerHTML = `
    <label>Ресурс ${inputCounter}:</label>
    <div class="dropdown-wrapper"><input type="text" class="in-res" placeholder="название"></div>
    <label>шт/мин:</label>
    <input type="number" class="in-rate" placeholder="скорость" step="any" min="0">
  `;
  container.appendChild(div);
  window.inputCounter = inputCounter;

  const newInput = div.querySelector('.in-res');
  initCustomDropdown(newInput, getResourceOptions);
  newInput.addEventListener('blur', function() {
    this.value = normalizeString(this.value);
  });
});

document.getElementById('addOutputBtn').addEventListener('click', function() {
  const container = document.getElementById('outputsContainer');
  if (container.children.length >= 8) {
    alert('Максимум 8 выходов.');
    return;
  }
  outputCounter++;
  const div = document.createElement('div');
  div.className = 'input-group';
  div.innerHTML = `
    <label>Ресурс ${outputCounter}:</label>
    <div class="dropdown-wrapper"><input type="text" class="out-res" placeholder="название"></div>
    <label>шт/мин:</label>
    <input type="number" class="out-rate" placeholder="скорость" step="any" min="0">
  `;
  container.appendChild(div);
  window.outputCounter = outputCounter;

  const newInput = div.querySelector('.out-res');
  initCustomDropdown(newInput, getResourceOptions);
  newInput.addEventListener('blur', function() {
    this.value = normalizeString(this.value);
  });
});

// ---- Автозаполнение из первого выхода ----
function initAutoFillFromOutput() {
  const outputsContainer = document.getElementById('outputsContainer');
  if (!outputsContainer) return;

  outputsContainer.addEventListener('input', function(e) {
    if (editingIndex >= 0) return;

    const target = e.target;
    if (!target.classList.contains('out-res') && !target.classList.contains('out-rate')) return;

    const firstGroup = outputsContainer.querySelector('.input-group');
    if (!firstGroup) return;
    if (!firstGroup.contains(target)) return;

    const resInput = firstGroup.querySelector('.out-res');
    const rateInput = firstGroup.querySelector('.out-rate');
    const recipeNameInput = document.getElementById('recipeName');
    const rateOutInput = document.getElementById('rateOut');

    if (resInput && target === resInput) {
      recipeNameInput.value = resInput.value;
    }

    if (rateInput && target === rateInput) {
      const val = parseFloat(rateInput.value);
      if (!isNaN(val) && val > 0) {
        rateOutInput.value = val;
      }
    }
  });
}

// ---- Переключение вида ----
function setView(view) {
  currentView = view;
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  if (lastPlanData) {
    renderPlan(lastPlanData);
    if (view === 'graph') {
      setTimeout(() => {
        const info = document.getElementById('infoText');
        if (info) info.textContent = 'Кликните на конечный продукт, чтобы подсветить его цепочку производства. Клик на любой блок — зачёркивание. Клик на линию — подсветка линии.';
      }, 10);
    }
  }
}

document.getElementById('viewTextBtn').addEventListener('click', function() {
  setView('text');
});

document.getElementById('viewGraphBtn').addEventListener('click', function() {
  setView('graph');
});

// ---- Основная функция рендеринга ----
function renderPlan(planData) {
  const resultDiv = document.getElementById('planResult');
  if (!planData) {
    resultDiv.innerHTML = 'Нет данных для отображения.';
    return;
  }

  if (currentView === 'text') {
    resultDiv.innerHTML = renderText(planData);
  } else {
    if (!graphData || graphData._planData !== planData) {
      const { trees, targets } = planData;
      const entries = Object.entries(trees);
      if (entries.length === 0) {
        resultDiv.innerHTML = 'Нет данных для схемы.';
        return;
      }
      const [target, tree] = entries[0];
      const rate = targets[target];
      graphData = buildGraphFromTree(tree, target, rate);
      graphData._planData = planData;

      // Генерация уникальных цветов для каждого ребра
      const edges = graphData.edges;
      const totalEdges = edges.length;
      const edgeColors = {};
      edges.forEach((edge, index) => {
        const hue = (index * 37) % 360; // равномерное распределение по кругу
        const color = `hsl(${hue}, 70%, 65%)`;
        edgeColors[`${edge.from}-${edge.to}`] = color;
      });
      graphData._edgeColors = edgeColors;
    }
    resultDiv.innerHTML = renderGraphHTML();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        drawGraphLines();
        attachNodeEvents();
        attachLineEvents();
      });
    });
  }
}

// ---- Текстовый рендер ----
function renderText(planData) {
  const { trees, stats, energy, targets } = planData;
  let html = '';
  for (const [target, tree] of Object.entries(trees)) {
    html += `<strong>План для "${target}" (${targets[target]} шт/мин):</strong><br><br>`;
    html += formatPlan(tree, 0, targets[target], targets[target]);
    html += '<br>';
  }

  if (energy && energy > 0) {
    html += `<br><span class="result-highlight-energy">Общее энергопотребление: ${energy} кВт/мин</span><br><br>`;
  }

  if (stats) {
    html += '<strong>Количество общее зданий:</strong><br>';
    for (const [building, resources] of Object.entries(stats)) {
      html += `<div class="plan-item" onclick="toggleCross(this)"><strong>${building}:</strong></div>`;
      for (const [resource, count] of Object.entries(resources)) {
        html += `<div class="plan-item" onclick="toggleCross(this)">&nbsp;&nbsp;- ${resource}: ${count} шт</div>`;
      }
    }
  }
  return html;
}

function formatPlan(node, level, targetRate, requiredRate = null) {
  const indent = '  '.repeat(level);
  const building = node.building || 'Неизвестное здание';
  const count = node.count || 1;
  const outputRate = node.outputRate || 0;
  const totalOutput = count * outputRate;
  const energy = node.totalEnergy || 0;

  let line = `${indent}🏭 ${building} × <span class="result-highlight-count">${count}</span>`;
  if (outputRate > 0) {
    line += ` (каждая ${outputRate} шт/мин`;
    if (totalOutput > 0) {
      line += `, всего ${totalOutput} шт/мин`;
    }
    if (energy > 0) {
      line += `, энергия: <span class="result-highlight-energy">${energy}</span> кВт/мин`;
    }
    line += `)`;
  }

  let balanceHtml = '';
  if (requiredRate !== null) {
    const diff = totalOutput - requiredRate;
    if (Math.abs(diff) < 0.001) {
      balanceHtml = ' <span class="result-balanced">(ровно)</span>';
    } else if (diff > 0) {
      balanceHtml = ` <span class="result-surplus">(излишек ${diff.toFixed(2)} шт/мин)</span>`;
    } else {
      balanceHtml = ` <span class="result-deficit">(дефицит ${Math.abs(diff).toFixed(2)} шт/мин)</span>`;
    }
  }

  let html = `<div class="plan-item" onclick="toggleCross(this)">${line}${balanceHtml}</div>`;

  if (node.inputs && Object.keys(node.inputs).length > 0) {
    for (const [res, value] of Object.entries(node.inputs)) {
      if (typeof value === 'object' && value.building) {
        const recipe = node.recipe;
        let inputRate = 0;
        if (recipe) {
          const inp = recipe.inputs.find(i => i.resource === res);
          if (inp) inputRate = inp.rate * count;
        }
        let subLine = `${indent}  └─ <span class="result-highlight-resource">${res}</span>`;
        if (inputRate > 0) {
          subLine += `: требуется ${inputRate} шт/мин`;
        } else {
          subLine += `:`;
        }
        html += `<div class="plan-item" onclick="toggleCross(this)">${subLine}</div>`;
        html += formatPlan(value, level + 2, targetRate, inputRate);
      } else {
        let subLine = `${indent}  └─ <span class="result-highlight-resource">${res}</span>: ${value} шт/мин (сырьё)`;
        html += `<div class="plan-item" onclick="toggleCross(this)">${subLine}</div>`;
      }
    }
  }

  return html;
}

function collectBuildingStats(node, stats) {
  const building = node.building;
  const resource = node.producedResource;
  if (!stats[building]) stats[building] = {};
  stats[building][resource] = (stats[building][resource] || 0) + node.count;

  if (node.inputs) {
    for (const subNode of Object.values(node.inputs)) {
      if (typeof subNode === 'object' && subNode.building) {
        collectBuildingStats(subNode, stats);
      }
    }
  }
}

function calculateTotalEnergy(node) {
  let sum = node.totalEnergy || 0;
  if (node.inputs) {
    for (const value of Object.values(node.inputs)) {
      if (typeof value === 'object' && value.building) {
        sum += calculateTotalEnergy(value);
      }
    }
  }
  return sum;
}

// ---- Одиночный расчёт ----
document.getElementById('calculateBtn').addEventListener('click', async function() {
  let target = document.getElementById('targetResource').value.trim();
  const rate = parseFloat(document.getElementById('targetRate').value);
  target = normalizeString(target);

  if (!target) {
    alert('Введите или выберите название ресурса.');
    return;
  }
  if (isNaN(rate) || rate <= 0) {
    alert('Введите целевую скорость (положительное число).');
    return;
  }

  const candidates = recipes.filter(r => r.outputs.some(o => o.resource === target));
  if (candidates.length === 0) {
    document.getElementById('planResult').innerHTML = `❌ Ресурс "${target}" не производится ни одним рецептом.`;
    return;
  }

  let chosenRootRecipe = null;
  if (candidates.length === 1) {
    chosenRootRecipe = candidates[0];
  } else {
    chosenRootRecipe = await showRecipeChoice(target, candidates);
  }

  try {
    const result = await planProduction(
      target,
      rate,
      recipes,
      new Set(),
      chosenRootRecipe,
      showRecipeChoice
    );

    if (!result) {
      document.getElementById('planResult').innerHTML = `❌ Не удалось построить план.`;
      return;
    }

    const trees = { [target]: result };
    const stats = {};
    collectBuildingStats(result, stats);
    const energy = calculateTotalEnergy(result);

    lastPlanData = {
      trees,
      stats,
      energy,
      targets: { [target]: rate }
    };

    highlightedNodeId = null;
    crossedNodes.clear();
    highlightedLines.clear();
    graphData = null;
    renderPlan(lastPlanData);
  } catch (error) {
    console.error('Ошибка при расчёте:', error);
    alert('Произошла ошибка: ' + error.message);
  }
});

function showRecipeChoice(resource, candidates) {
  return new Promise((resolve) => {
    const resultDiv = document.getElementById('planResult');
    let html = `<strong>Выберите рецепт для производства "${resource}":</strong><br><br>`;
    candidates.forEach((rec, idx) => {
      const ins = rec.inputs.map(i => `${i.resource} (${i.rate}/мин)`).join(', ');
      const outs = rec.outputs.map(o => `${o.resource} (${o.rate}/мин)`).join(', ');
      const energy = rec.energyPerMachine || 0;
      html += `
        <div style="background: #1e3a5a; padding: 8px; margin-bottom: 6px; border-radius: 4px;">
          <strong>${rec.name}</strong> (здание: ${rec.building})<br>
          Вход: ${ins || '—'} | Выход: ${outs}<br>
          Энергия: ${energy} кВт/мин на машину<br>
          <button class="choice-recipe-btn" data-idx="${idx}" style="margin-top: 4px;">✅ Выбрать</button>
        </div>
      `;
    });
    resultDiv.innerHTML = html;

    resultDiv.querySelectorAll('.choice-recipe-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        const idx = parseInt(this.dataset.idx);
        const selected = candidates[idx];
        resolve(selected);
      });
    });
  });
}

// ---- ГРАФИЧЕСКИЙ РЕНДЕР (СХЕМА) ----
function renderGraphHTML() {
  if (!graphData) return '';
  const { nodes } = graphData;

  const colLabels = ['Сырьё', 'Первичная', 'Вторичная', 'Третичная', 'Готовая'];
  const cols = [[], [], [], [], []];
  nodes.forEach(n => {
    if (n.column >= 0 && n.column < 5) cols[n.column].push(n);
  });

  let html = `<div style="position:relative; min-height:600px;">`;
  html += `<button id="resetHighlightBtn" style="position:absolute; top:10px; right:10px; z-index:10; background:#dc3545; border:none; color:#fff; padding:4px 12px; border-radius:4px; cursor:pointer; font-size:12px;">🔄 Сбросить всё</button>`;
  html += `<div id="schemeRoot" style="display:flex; gap:20px; justify-content:flex-start; align-items:stretch; padding-bottom:40px;">`;

  cols.forEach((colNodes, idx) => {
    html += `<div class="column" data-column="${idx}" style="display:flex; flex-direction:column; justify-content:center; gap:30px; flex:0 0 160px; min-width:140px;">`;
    html += `<div style="text-align:center; font-weight:bold; color:#aaccff; margin-bottom:10px; font-size:13px; text-transform:uppercase;">${colLabels[idx]}</div>`;
    colNodes.forEach(n => {
      const crossedClass = crossedNodes.has(n.id) ? 'crossed' : '';
      const balanceHtml = n.balance ? `<div class="balance ${n.balanceClass}">${n.balance}</div>` : '';
      html += `<div class="node ${n.type} ${crossedClass}" id="node-${n.id}" data-id="${n.id}" data-listener="false" style="background:#1e3a5a; border:2px solid #4a7a9c; border-radius:8px; padding:8px 10px; text-align:center; cursor:pointer; box-shadow:0 2px 8px rgba(0,0,0,0.3); min-width:100px; user-select:none; position:relative; z-index:2; font-size:12px;">
        <div class="title">${n.label}</div>
        <div class="sub">${n.sub.replace(/\n/g, ' • ')}</div>
        ${balanceHtml}
      </div>`;
    });
    html += `</div>`;
  });

  html += `</div>`;
  html += `<svg class="lines-svg" id="graphSvg" style="position:absolute; top:0; left:0; width:100%; height:100%; z-index:1; pointer-events: none;"></svg>`;
  html += `</div>`;
  html += `<div id="infoText" style="display:flex; gap:20px; justify-content:center; margin:10px 0; font-size:12px; flex-wrap:wrap; color:#aaccff;">
    <span><span style="display:inline-block; width:16px; height:16px; background:#2a4a3c; border:1px solid #ffaa66; border-radius:50%; vertical-align:middle;"></span> Сырьё</span>
    <span><span style="display:inline-block; width:16px; height:16px; background:#1e4a6c; border:1px solid #66ccff; border-radius:50%; vertical-align:middle;"></span> Промежуточные</span>
    <span><span style="display:inline-block; width:16px; height:16px; background:#4a3c2a; border:1px solid #ffdd99; border-radius:50%; vertical-align:middle;"></span> Конечный</span>
    <span style="color:#88ff88;">🟢 Избыток</span>
    <span style="color:#ff6b6b;">🔴 Дефицит</span>
    <span style="color:#fff;">→ Выход (справа)  ← Вход (слева)</span>
    <span style="color:#fff; margin-left:10px;">| 🌈 Все линии разных цветов</span>
  </div>`;
  return html;
}

// ---- Построение графа из дерева ----
function buildGraphFromTree(node, targetResource, targetRate) {
  const nodes = [];
  const edges = [];

  function traverse(current, parentId, depth) {
    const id = `n${nodes.length}`;
    const building = current.building || 'Неизвестное';
    const count = current.count || 1;
    const outputRate = current.outputRate || 0;
    const totalOutput = count * outputRate;
    const resource = current.producedResource || '?';

    let type = 'intermediate';
    let column = Math.min(depth, 4);
    if (!current.inputs || Object.keys(current.inputs).length === 0) {
      type = 'raw';
      column = 0;
    } else if (resource === targetResource) {
      type = 'final';
      column = 4;
    } else {
      column = Math.min(depth + 1, 3);
    }

    const label = `${building} × ${count}`;
    const sub = `${resource}\n${totalOutput.toFixed(1)} шт/мин`;
    let balance = '';
    let balanceClass = '';
    if (parentId === null && targetRate) {
      const diff = totalOutput - targetRate;
      if (Math.abs(diff) < 0.01) {
        balance = 'ровно';
        balanceClass = 'equal';
      } else if (diff > 0) {
        balance = `излишек ${diff.toFixed(2)}`;
        balanceClass = 'surplus';
      } else {
        balance = `дефицит ${Math.abs(diff).toFixed(2)}`;
        balanceClass = 'deficit';
      }
    }

    nodes.push({
      id, label, sub, balance, balanceClass, type, column,
      resource, count, outputRate, totalOutput
    });

    if (parentId !== null) {
      edges.push({ from: parentId, to: id, color: 'common' });
    }

    if (current.inputs) {
      for (const [res, value] of Object.entries(current.inputs)) {
        if (typeof value === 'object' && value.building) {
          traverse(value, id, depth + 1);
        }
      }
    }
  }

  traverse(node, null, 0);
  return { nodes, edges, targetResource, targetRate };
}

// ---- Отрисовка линий (все уникальные цвета) ----
function drawGraphLines() {
  const svg = document.getElementById('graphSvg');
  const schemeRoot = document.getElementById('schemeRoot');
  if (!svg || !schemeRoot || !graphData) return;
  const rect = schemeRoot.getBoundingClientRect();
  svg.setAttribute('width', rect.width);
  svg.setAttribute('height', rect.height);
  svg.innerHTML = '';

  const { nodes, edges, _edgeColors } = graphData;
  const edgeColors = _edgeColors || {};

  let activeNodeIds = new Set();
  if (highlightedNodeId) {
    const reverseEdges = {};
    edges.forEach(e => {
      if (!reverseEdges[e.to]) reverseEdges[e.to] = [];
      reverseEdges[e.to].push(e.from);
    });
    const stack = [highlightedNodeId];
    while (stack.length) {
      const cur = stack.pop();
      if (activeNodeIds.has(cur)) continue;
      activeNodeIds.add(cur);
      if (reverseEdges[cur]) {
        reverseEdges[cur].forEach(p => stack.push(p));
      }
    }
  }

  const nodeRects = {};
  nodes.forEach(n => {
    const el = document.getElementById(`node-${n.id}`);
    if (el) {
      const r = el.getBoundingClientRect();
      nodeRects[n.id] = {
        left: r.left - rect.left,
        right: r.right - rect.left,
        top: r.top - rect.top,
        bottom: r.bottom - rect.top,
        centerY: (r.top + r.bottom)/2 - rect.top
      };
    }
  });

  edges.forEach(edge => {
    const from = nodeRects[edge.from];
    const to = nodeRects[edge.to];
    if (!from || !to) return;

    const edgeKey = `${edge.from}-${edge.to}`;
    const baseColor = edgeColors[edgeKey] || '#aaa';
    const isActive = activeNodeIds.size === 0 || (activeNodeIds.has(edge.from) && activeNodeIds.has(edge.to));
    const highlighted = highlightedLines.has(edgeKey);
    const strokeColor = baseColor;
    const strokeWidth = highlighted ? 6 : (isActive ? 4 : 2);
    const opacity = (activeNodeIds.size > 0 && !isActive) ? 0.2 : 1;
    const arrowSize = highlighted ? 10 : 7;

    const y1 = from.centerY;
    const y2 = to.centerY;
    const x1 = from.right;
    const x2 = to.left;
    const midX = (x1 + x2) / 2;

    // Линия
    const points = `${x1},${y1} ${midX},${y1} ${midX},${y2} ${x2},${y2}`;
    const polyline = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    polyline.setAttribute('points', points);
    polyline.setAttribute('stroke', strokeColor);
    polyline.setAttribute('stroke-width', strokeWidth);
    polyline.setAttribute('fill', 'none');
    polyline.setAttribute('opacity', opacity);
    polyline.setAttribute('data-edge-key', edgeKey);
    polyline.style.pointerEvents = 'auto';
    polyline.style.cursor = 'pointer';
    if (isActive || highlighted) polyline.classList.add('highlight');
    svg.appendChild(polyline);

    // Стрелка выход (вправо)
    const outX = x1 + 2;
    const outArrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    outArrow.setAttribute('d', `M ${outX} ${y1 - arrowSize/2} L ${outX + arrowSize} ${y1} L ${outX} ${y1 + arrowSize/2} Z`);
    outArrow.setAttribute('fill', strokeColor);
    outArrow.setAttribute('stroke', 'none');
    outArrow.setAttribute('opacity', opacity);
    outArrow.setAttribute('data-edge-key', edgeKey);
    outArrow.style.pointerEvents = 'auto';
    outArrow.style.cursor = 'pointer';
    if (isActive || highlighted) outArrow.classList.add('highlight');
    svg.appendChild(outArrow);

    // Стрелка вход (влево)
    const inX = x2 - 2;
    const inArrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    inArrow.setAttribute('d', `M ${inX} ${y2 - arrowSize/2} L ${inX - arrowSize} ${y2} L ${inX} ${y2 + arrowSize/2} Z`);
    inArrow.setAttribute('fill', strokeColor);
    inArrow.setAttribute('stroke', 'none');
    inArrow.setAttribute('opacity', opacity);
    inArrow.setAttribute('data-edge-key', edgeKey);
    inArrow.style.pointerEvents = 'auto';
    inArrow.style.cursor = 'pointer';
    if (isActive || highlighted) inArrow.classList.add('highlight');
    svg.appendChild(inArrow);
  });

  document.querySelectorAll('.node').forEach(el => {
    const id = el.dataset.id;
    if (highlightedNodeId) {
      if (activeNodeIds.has(id)) {
        el.classList.add('highlight');
        el.classList.remove('faded');
      } else {
        el.classList.add('faded');
        el.classList.remove('highlight');
      }
    } else {
      el.classList.remove('faded', 'highlight');
    }
  });
}

// ---- Навешивание обработчиков на узлы ----
function attachNodeEvents() {
  document.querySelectorAll('#schemeRoot .node').forEach(node => {
    if (node.dataset.listener === 'true') return;
    node.dataset.listener = 'true';
    const id = node.dataset.id;

    if (node.classList.contains('final')) {
      node.addEventListener('click', function(e) {
        e.stopPropagation();
        if (highlightedNodeId === id) {
          highlightedNodeId = null;
          const info = document.getElementById('infoText');
          if (info) info.textContent = 'Кликните на конечный продукт, чтобы подсветить его цепочку производства. Клик на любой блок — зачёркивание. Клик на линию — подсветка линии.';
        } else {
          highlightedNodeId = id;
          const info = document.getElementById('infoText');
          if (info) info.textContent = `Подсвечен путь для "${node.querySelector('.title').textContent}". Кликните ещё раз для сброса.`;
        }
        drawGraphLines();
      });
    } else {
      node.addEventListener('click', function(e) {
        e.stopPropagation();
        if (crossedNodes.has(id)) {
          crossedNodes.delete(id);
          node.classList.remove('crossed');
        } else {
          crossedNodes.add(id);
          node.classList.add('crossed');
        }
        drawGraphLines();
      });
    }
  });
}

// ---- Навешивание обработчиков на линии ----
function attachLineEvents() {
  const svg = document.getElementById('graphSvg');
  if (!svg) return;
  svg.addEventListener('click', function(e) {
    const target = e.target.closest('[data-edge-key]');
    if (!target) return;
    e.stopPropagation();
    const edgeKey = target.dataset.edgeKey;
    if (highlightedLines.has(edgeKey)) {
      highlightedLines.delete(edgeKey);
    } else {
      highlightedLines.add(edgeKey);
    }
    drawGraphLines();
  });
}

// ---- Обработчик кнопки сброса ----
document.addEventListener('click', function(e) {
  if (e.target.closest('#resetHighlightBtn')) {
    if (currentView !== 'graph') return;
    highlightedNodeId = null;
    highlightedLines.clear();
    const info = document.getElementById('infoText');
    if (info) info.textContent = 'Кликните на конечный продукт, чтобы подсветить его цепочку производства. Клик на любой блок — зачёркивание. Клик на линию — подсветка линии.';
    drawGraphLines();
  }
});

// ---- Множественный расчёт (заглушка) ----
document.getElementById('calculateAllBtn').addEventListener('click', async function() {
  alert('Множественный расчёт пока только в текстовом режиме. Скоро добавим схему.');
});

// ---- Экспорт ----
document.getElementById('exportBtn').addEventListener('click', async function() {
  if (!recipes.length) {
    alert('Нет рецептов для экспорта.');
    return;
  }
  let text = '# Рецепты для Foundry\n\n';
  recipes.forEach(rec => {
    text += `Здание: ${rec.building}\n`;
    text += `Рецепт: ${rec.name}\n`;
    const ins = rec.inputs.map(i => `${i.resource} (${i.rate}/мин)`).join(', ');
    const outs = rec.outputs.map(o => `${o.resource} (${o.rate}/мин)`).join(', ');
    text += `  Вход: ${ins || '—'}\n`;
    text += `  Выход: ${outs}\n`;
    text += `  Скорость одной машины: ${rec.rateOut} шт/мин\n`;
    text += `  Энергопотребление: ${rec.energyPerMachine || 0} кВт/мин\n\n`;
  });
  const result = await ipcRenderer.invoke('export-text', text);
  if (result.success) alert('Экспорт выполнен!');
});

document.getElementById('exportPlanBtn').addEventListener('click', async function() {
  const planHtml = document.getElementById('planResult').innerHTML;
  if (!planHtml || planHtml === 'Пока ничего не рассчитано.') {
    alert('Сначала рассчитайте план.');
    return;
  }
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = planHtml;
  const plainText = tempDiv.textContent || tempDiv.innerText || planHtml;
  const result = await ipcRenderer.invoke('export-text', plainText);
  if (result.success) alert('План экспортирован!');
});

window.toggleCross = function(element) {
  element.classList.toggle('crossed');
};

// ---- Управление целями ----
function addTargetRow(resource = '', rate = '') {
  const container = document.getElementById('targetsContainer');
  const div = document.createElement('div');
  div.className = 'input-group target-row';
  div.innerHTML = `
    <label>Цель:</label>
    <div class="dropdown-wrapper"><input type="text" class="target-res" placeholder="ресурс" value="${resource}"></div>
    <label>шт/мин:</label>
    <input type="number" class="target-rate" placeholder="скорость" step="any" min="0.01" value="${rate}">
    <button class="deleteTargetBtn">✖</button>
  `;
  container.appendChild(div);

  const resInput = div.querySelector('.target-res');
  initCustomDropdown(resInput, getResourceOptions);
  resInput.addEventListener('blur', function() {
    this.value = normalizeString(this.value);
  });

  div.querySelector('.deleteTargetBtn').addEventListener('click', function() {
    if (container.children.length > 1) {
      container.removeChild(div);
    } else {
      alert('Должна быть хотя бы одна цель.');
    }
  });
}

document.getElementById('addTargetBtn').addEventListener('click', function() {
  addTargetRow();
});

document.getElementById('clearTargetsBtn').addEventListener('click', function() {
  const container = document.getElementById('targetsContainer');
  container.innerHTML = '';
  addTargetRow();
});

// ---- Перерисовка линий при изменении размера ----
window.addEventListener('resize', function() {
  if (lastPlanData && currentView === 'graph') {
    drawGraphLines();
  }
});

console.log('✅ renderer.js загружен (все линии уникальных цветов).');