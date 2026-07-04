import express from 'express';

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 8080;
const PRODUCT_CATALOG_URL = process.env.PRODUCT_CATALOG_URL || 'http://product-catalog:8080';
const ORDERS_URL = process.env.ORDERS_URL || 'http://orders:8080';

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'frontend' }));

app.get('/', async (_req, res) => {
  res.send(`<!doctype html>
<html>
<head><title>Cilium Shop</title></head>
<body style="font-family: sans-serif; max-width: 640px; margin: 40px auto;">
  <h1>Cilium Shop</h1>
  <p>Demo storefront for Cilium Network Policies + Mutual Authentication.</p>
  <div id="products">Loading products...</div>
  <h2>Place an order</h2>
  <form id="order-form">
    <input name="productId" placeholder="product id (e.g. sku-001)" required />
    <input name="quantity" type="number" min="1" value="1" required />
    <button type="submit">Buy</button>
  </form>
  <pre id="result"></pre>
  <script>
    fetch('/api/products').then(r => r.json()).then(items => {
      document.getElementById('products').innerHTML =
        '<ul>' + items.map(p => \`<li>\${p.id} - \${p.name} - $\${p.price}</li>\`).join('') + '</ul>';
    });
    document.getElementById('order-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = { productId: fd.get('productId'), quantity: Number(fd.get('quantity')) };
      const r = await fetch('/api/orders', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
      document.getElementById('result').textContent = JSON.stringify(await r.json(), null, 2);
    });
  </script>
</body>
</html>`);
});

app.get('/api/products', async (_req, res) => {
  try {
    const r = await fetch(`${PRODUCT_CATALOG_URL}/products`);
    res.status(r.status).json(await r.json());
  } catch (err) {
    res.status(502).json({ error: 'product-catalog unreachable', detail: err.message });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const r = await fetch(`${ORDERS_URL}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req.body),
    });
    res.status(r.status).json(await r.json());
  } catch (err) {
    res.status(502).json({ error: 'orders unreachable', detail: err.message });
  }
});

app.listen(PORT, () => console.log(`frontend listening on :${PORT}`));
