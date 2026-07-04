import express from 'express';

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 8080;

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'payments' }));

// This endpoint is only reachable over a connection Cilium has already
// authenticated node-to-node via SPIFFE/SPIRE mutual auth (see
// k8s/mtls/cnp-orders-to-payments-mtls.yaml). The app itself never handles
// certificates - Cilium's datapath enforces the handshake before packets
// reach this container.
app.post('/charge', (req, res) => {
  const { amount, productId } = req.body || {};
  if (!amount || !productId) {
    return res.status(400).json({ error: 'amount and productId are required' });
  }
  console.log(`[payments] authorized charge of $${amount} for ${productId} from ${req.ip}`);
  res.json({ status: 'charged', amount, productId, transactionId: `txn-${Date.now()}` });
});

app.listen(PORT, () => console.log(`payments listening on :${PORT}`));
