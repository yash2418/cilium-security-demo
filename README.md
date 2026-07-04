# Cilium Shop

A small e-commerce demo (frontend, product-catalog, orders, payments,
postgres) built to demonstrate **Cilium Network Policies** (L3/L4 and L7
HTTP-aware) and **Cilium Mutual Authentication** (SPIFFE/SPIRE-based mTLS)
on Kubernetes.

## Repo layout

```
services/            source + Dockerfile for each app
  frontend/           public UI, proxies to product-catalog + orders
  product-catalog/    read-only product list
  orders/             places orders, calls product-catalog + payments + postgres
  payments/           charges orders - the "sensitive" service; mTLS is optional (not required)
k8s/
  base/               Deployments/Services/namespace (kustomize)
  network-policies/   default-deny + allow-list CiliumNetworkPolicies (apply first)
  mtls/               CiliumNetworkPolicy requiring mutual auth on orders->payments
infra/
  eksctl-cluster.yaml build the EKS cluster
  install-cilium.sh   install plain Cilium as the CNI (network policy only, no mTLS)
  install-mtls.sh     later, optional: upgrade to add SPIRE + mutual authentication
docs/
  DEPLOY.md           full step-by-step deployment guide
  ARCHITECTURE.md     traffic flow + policy design explanation
docker-compose.yml    local sanity check, no policies/mTLS involved
```

## Building the application images

Each service is a small Node 20 + Express app with its own `Dockerfile`.
Build and push all four to your own registry (ECR, in the EKS walkthrough)
before deploying to Kubernetes:

```bash
export REGISTRY=<your-registry>   # e.g. 123456789012.dkr.ecr.us-east-1.amazonaws.com/cilium-shop

for svc in product-catalog orders payments frontend; do
  docker build -t "$REGISTRY/$svc:v1" services/$svc
  docker push "$REGISTRY/$svc:v1"
done
```

`k8s/base/kustomization.yaml` has an `images:` section with `<ECR_REGISTRY>`
placeholders - point it at the same registry (see docs/DEPLOY.md) so
`kubectl apply -k k8s/base` pulls the images you just pushed.

## Running locally first (optional sanity check)

Before deploying to Kubernetes, you can smoke-test the four services with
Docker Compose - this has no network policies or mTLS, it's purely to
confirm the application code works end-to-end:

```bash
docker compose up --build
```

Then open http://localhost:8080, browse products, and place an order. Check
`docker compose logs -f orders payments` to see the order -> charge call
succeed.

## Deploying to Kubernetes (EKS) with Cilium policies + mTLS

See [docs/DEPLOY.md](docs/DEPLOY.md) for the full walkthrough:
provisioning an EKS cluster, installing Cilium with Mutual Authentication
enabled, deploying the app, then layering on network policies and mTLS
step by step so you can demonstrate each one working (and being enforced)
individually.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the traffic diagram
and the reasoning behind each policy - useful as source material for the
article itself.

## Cilium installation (chaining / BYONCI mode)

This workspace installs Cilium in chaining (BYONCI) mode using the
configuration file at `infra/values.yaml`. The installation follows the
approach described in the Cilium blog post:

https://cilium.io/blog/2025/07/08/byonci-overlay-install/

Example Helm install command (adjust repository/namespace as needed):

```bash
helm repo add cilium https://helm.cilium.io/
helm repo update
helm upgrade --install cilium cilium/cilium --namespace kube-system --create-namespace -f infra/values.yaml
```

Note: mTLS is optional for this demo and is not required for L7 policy
enforcement. The default L7 policy for the payments service is defined in
`k8s/network-policies/04-allow-payments-ingress.yaml` and restricts access
to `GET /health` and `POST /charge` to pods with `app=orders`. Do not
enable mTLS unless you intend to enforce SPIFFE identities on top of the
same L3/L4/L7 rules.
