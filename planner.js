/**
 * Рекурсивное планирование с поддержкой интерактивного выбора рецепта
 * для каждого ресурса, у которого есть несколько альтернатив.
 *
 * @param {string} targetResource   - название ресурса
 * @param {number} targetRate       - требуемая скорость (шт/мин)
 * @param {Array}  recipes          - массив всех рецептов
 * @param {Set}    visited          - для предотвращения циклов
 * @param {Object} forcedRecipe     - принудительный рецепт (для корневого уровня)
 * @param {Function} choiceHandler  - async (resource, candidates) => выбранный рецепт
 * @returns {Promise<Object|null>}  - узел дерева или null
 */
async function planProduction(targetResource, targetRate, recipes, visited = new Set(), forcedRecipe = null, choiceHandler = null) {
  // Защита от бесконечной рекурсии
  if (visited.has(targetResource)) {
    return null;
  }
  visited.add(targetResource);

  // 1. Получаем список кандидатов
  let candidates;
  if (forcedRecipe) {
    // Проверяем, что принудительный рецепт действительно производит targetResource
    if (forcedRecipe.outputs.some(o => o.resource === targetResource)) {
      candidates = [forcedRecipe];
    } else {
      visited.delete(targetResource);
      return null;
    }
  } else {
    candidates = recipes.filter(r => r.outputs.some(o => o.resource === targetResource));
  }

  if (candidates.length === 0) {
    visited.delete(targetResource);
    return null;
  }

  // 2. Если больше одного кандидата – вызываем выбор (если есть обработчик)
  let selectedRecipe = candidates[0];
  if (candidates.length > 1 && choiceHandler) {
    try {
      selectedRecipe = await choiceHandler(targetResource, candidates);
    } catch (error) {
      console.error('Ошибка при выборе рецепта:', error);
      visited.delete(targetResource);
      return null;
    }
  }

  // 3. Строим узел для выбранного рецепта
  const output = selectedRecipe.outputs.find(o => o.resource === targetResource);
  const ratePerMachine = output.rate;
  const machines = Math.ceil(targetRate / ratePerMachine);

  const node = {
    building: selectedRecipe.building,
    count: machines,
    recipe: selectedRecipe,
    outputRate: ratePerMachine,
    energyPerMachine: selectedRecipe.energyPerMachine || 0,
    totalEnergy: machines * (selectedRecipe.energyPerMachine || 0),
    inputs: {},
    producedResource: targetResource   // <--- добавлено для статистики
  };

  // 4. Рекурсивно обрабатываем входы
  for (const input of selectedRecipe.inputs) {
    const neededRate = machines * input.rate;
    const subPlan = await planProduction(
      input.resource,
      neededRate,
      recipes,
      visited,
      null,
      choiceHandler
    );
    if (subPlan) {
      node.inputs[input.resource] = subPlan;
    } else {
      // Если не удалось построить план, считаем ресурс сырьём
      node.inputs[input.resource] = neededRate;
    }
  }

  visited.delete(targetResource);
  return node;
}

module.exports = { planProduction };