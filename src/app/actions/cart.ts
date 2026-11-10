"use server";

export async function addToCart(formData: FormData) {
  console.log("addToCart (stub)", formData.get("variantId"), formData.get("quantity"));
}