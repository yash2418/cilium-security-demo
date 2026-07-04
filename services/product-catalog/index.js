import express from 'express';

const app = express();
const PORT = process.env.PORT || 8080;

const PRODUCTS = [
  { id: 'sku-001', name: 'Cilium T-Shirt', price: 19.99 },
  { id: 'sku-002', name: 'eBPF Sticker Pack', price: 4.99 },
  { id: 'sku-003', name: 'eBPF Sticker Pack', price: 4.99 },
  { id: 'sku-004', name: 'Kubernetes Mug', price: 12.5 },
];

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'product-catalog' }));

app.get('/products', (_req, res) => {
  console.log(`[product-catalog] served product list to ${_req.ip}`);
  res.json(PRODUCTS);
});

app.get('/products/:id', (req, res) => {
  const product = PRODUCTS.find((p) => p.id === req.params.id);
  if (!product) return res.status(404).json({ error: 'not found' });
  res.json(product);
});

app.listen(PORT, () => console.log(`product-catalog listening on :${PORT}`));
