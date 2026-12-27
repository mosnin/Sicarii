export { fields } from "./fields";
export { records } from "./query";
export { listViews, storeView, deleteView } from "./views";
export { cellHistory, setFields } from "./values";
export { fieldList, recordQuery, history, saveCells, viewList, saveView, removeView } from "./contract";

export const descriptions = {
  sales_fields:
    "List CRM definitions by kind. Use fieldId, revision and current option IDs to choose columns.",
  sales_records:
    "Query contacts or companies, or run a saved view by ID and revision. Read cells in column order. Custom cells are [value,revision,definitionRevision].",
  sales_field_history:
    "Read prior values, labels, source and actor for a fieldId and record. Page with before.",
  sales_set_fields:
    "Set or clear up to 50 custom cells atomically. Pin each field and value revision. Repeat the same requestKey only for retries.",
  sales_views: "List visible saved views for one kind. Add id to load a definition and presentation.",
  sales_save_view:
    "Save a PRIVATE CRM view or revise one you own. Pass existing with id and revision to update.",
  sales_remove_view:
    "Delete one of your own private views by ID and revision. Records and fields are unchanged.",
} as const;
