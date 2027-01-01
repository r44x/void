/**
 * The sub views of Lists that are catalogues: entries (a machine, a platform, a program, a recipe), each
 * with rows of two texts (a label and a detail) and an optional note. This says where each keeps its data:
 * the collection of its entries, the collection of its rows, and the two fields of a row whose names are
 * not the same everywhere. Hardware came first and named its own; the others share theirs.
 */
export type CatalogData = { entries: string; rows: string; parent: string; detail: string }

export const CATALOGS = {
  hardware: { entries: 'hardware', rows: 'hardwareParts', parent: 'hardwareId', detail: 'model' },
  games: { entries: 'gamePlatforms', rows: 'games', parent: 'parentId', detail: 'detail' },
  gym: { entries: 'gymPrograms', rows: 'gymExercises', parent: 'parentId', detail: 'detail' },
  recipes: { entries: 'recipes', rows: 'recipeIngredients', parent: 'parentId', detail: 'detail' },
} as const satisfies Record<string, CatalogData>

export type CatalogId = keyof typeof CATALOGS

/** Where the steps of recipes are kept: the one catalogue whose entries have more than rows and a note. */
export const RECIPE_STEPS = 'recipeSteps'
