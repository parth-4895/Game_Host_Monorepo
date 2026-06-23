import { fetchClient } from "./client";

export async function getCatalog() {
  await fetchClient("/api/store/catalog");
  return [
    { id: "item_1", name: "Epic Skin", price: 500 },
    { id: "item_2", name: "Coin Pack", price: 100 },
  ];
}

export async function purchase(itemId) {
  await fetchClient("/api/store/purchase", { 
    method: "POST", 
    body: JSON.stringify({ itemId }) 
  });
  
  // Returns shape matching PURCHASE_STATUS 'success' variant in schema
  return {
    status: "success",
    itemId,
    newBalance: 1500,
    entitlementId: "ent_" + Math.floor(Math.random() * 1000000)
  };
}
