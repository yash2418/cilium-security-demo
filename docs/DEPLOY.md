# Deploying Cilium Shop to EKS

This walks through: provisioning an EKS cluster, installing plain Cilium
as the CNI, pushing images to ECR, deploying the app, and working through
network policies on their own first. SPIRE and mutual authentication
(mTLS) are a separate, later step (section 6) - you don't need them at
all to learn and demo `CiliumNetworkPolicy`.

## Prerequisites

- `aws` CLI, authenticated (`aws sts get-caller-identity` works)
- `eksctl`, `kubectl`, `helm`, `docker`
- An AWS account with permission to create EKS clusters, VPCs, and ECR repos

## 1. Provision the EKS cluster

`infra/eksctl-cluster.yaml` defines a cluster named `cilium-shop` with a
**2-node managed node group of `t3.medium` instances**. No `vpc:` block is
set, so eksctl provisions its own managed VPC (public + private subnets
across 3 AZs, NAT gateway, route tables) automatically - you don't need to
bring your own. Nodes are placed in the **public subnets with public IPs**
(no `privateNetworking`), so they're directly reachable from the internet -
simpler for a demo (no bastion/VPN needed to reach a NodePort), but keep
in mind the nodes themselves are internet-facing.

```bash
eksctl create cluster -f infra/eksctl-cluster.yaml
```

This takes ~15-20 minutes. It updates your local kubeconfig automatically.
Confirm:

```bash
kubectl get nodes
```

## 2. Install Cilium as the CNI

```bash
cd infra
./install-cilium.sh
cd ..
```

This script:
- Deletes the default `aws-node` (aws-vpc-cni) DaemonSet so Cilium owns pod
  networking
- Installs Cilium via Helm using its default VXLAN overlay + cluster-pool
  IPAM (deliberately *not* AWS ENI mode - ENI mode ties pod IP capacity to
  ENI slots per instance type, which gets tight fast on `t3.medium`;
  overlay mode sidesteps that entirely for a demo cluster)
- Enables `kubeProxyReplacement`
- Enables Hubble (+ Relay + UI) so you can visualize allowed/denied flows

No SPIRE, no mutual authentication - this is a plain CNI install, which is
all `CiliumNetworkPolicy` (L3/L4 and L7 HTTP rules) needs. Confirm Cilium
is healthy:

```bash
kubectl -n kube-system exec ds/cilium -- cilium status --brief
```

### Alternative: Chaining (BYONCI) install using `infra/values.yaml`

If you are running Cilium in chaining (BYONCI) mode instead of replacing
the cluster CNI, this repository includes a `infra/values.yaml` file
that configures the Helm chart for chaining. See the Cilium blog post for
details on BYONCI overlay installs:

https://cilium.io/blog/2025/07/08/byonci-overlay-install/

Install or upgrade Cilium in chaining mode with:

```bash
helm repo add cilium https://helm.cilium.io/
helm repo update
helm upgrade --install cilium cilium/cilium --namespace kube-system --create-namespace -f infra/values.yaml
```

This approach leaves the existing CNI in place and runs Cilium in a
chaining mode, suitable for environments where you cannot or do not want
to replace the platform CNI. The rest of the demo (network policies and
optional mTLS) works the same regardless of whether Cilium is installed
as the primary CNI or in chaining mode.

## 3. Build and push images

Create four ECR repos and push the images:

```bash
export AWS_REGION=us-east-1
export ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
export REGISTRY="${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com/cilium-shop"

for svc in product-catalog orders payments frontend; do
  aws ecr create-repository --repository-name "cilium-shop/$svc" --region "$AWS_REGION" || true
done

aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

for svc in product-catalog orders payments frontend; do
  docker build -t "$REGISTRY/$svc:v1" services/$svc
  docker push "$REGISTRY/$svc:v1"
done
```

Point the kustomization at your registry:

```bash
sed -i.bak "s#<ECR_REGISTRY>#${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com#g" k8s/base/kustomization.yaml
```

## 4. Deploy the application (no policies yet)

```bash
kubectl apply -k k8s/base
kubectl -n cilium-shop rollout status deployment/frontend
kubectl -n cilium-shop rollout status deployment/orders
kubectl -n cilium-shop rollout status deployment/payments
kubectl -n cilium-shop rollout status deployment/product-catalog
```

`frontend` is exposed as a `NodePort` on port `30080`. Since the nodes have
public IPs (step 1), open that port in the node security group and hit any
node's public IP directly:

```bash
NODE_SG=$(aws eks describe-cluster --name cilium-shop --query 'cluster.resourcesVpcConfig.clusterSecurityGroupId' --output text)
aws ec2 authorize-security-group-ingress --group-id "$NODE_SG" \
  --protocol tcp --port 30080 --cidr 0.0.0.0/0

kubectl get nodes -o wide   # note any EXTERNAL-IP
# open http://<NODE-EXTERNAL-IP>:30080, browse products, place an order
```

Confirm the app works with **no policies applied** yet (everything can
talk to everything).

Deploy the rogue pod too, so you have a "before" baseline:

```bash
kubectl apply -f k8s/network-policies/rogue-pod.yaml
kubectl -n cilium-shop exec deploy/rogue -- curl -sS -m 3 -o /dev/null -w "%{http_code}\n" http://payments:8080/health
# -> 200, reachable, because no policy restricts it yet
```

## 5. Apply network policies (L3/L4 + L7 HTTP)

Apply in order and re-test after each one - this is the demonstrable part
for the article:

```bash
kubectl apply -f k8s/network-policies/00-default-deny-ingress.yaml
# Everything is now unreachable, including the frontend NodePort.

kubectl apply -f k8s/network-policies/01-allow-frontend-ingress.yaml
# Frontend is reachable from the internet again, but it can't reach
# product-catalog or orders yet - the storefront page will fail to load
# products.

kubectl apply -f k8s/network-policies/02-allow-product-catalog-ingress.yaml
kubectl apply -f k8s/network-policies/03-allow-orders-ingress-egress.yaml
kubectl apply -f k8s/network-policies/04-allow-payments-ingress.yaml
kubectl apply -f k8s/network-policies/05-allow-postgres-ingress.yaml
```

Reload the storefront - it should fully work again, end to end.

Now prove the rogue pod is locked out even though the app works:

```bash
kubectl -n cilium-shop exec deploy/rogue -- curl -sS -m 3 http://payments:8080/health
# -> times out / connection dropped

kubectl -n cilium-shop exec deploy/rogue -- curl -sS -m 3 http://postgres:5432
# -> times out
```

And prove the L7 layer, not just L3/L4: exec into the **orders** pod
(which *is* allowed to reach product-catalog at L3/L4) and try a method
that isn't in the allow-list:

```bash
kubectl -n cilium-shop exec deploy/orders -- curl -sS -m 3 -X DELETE http://product-catalog:8080/products/sku-001
# -> dropped by Cilium's L7 (Envoy) enforcement, even though orders is
#    allowed to reach product-catalog on port 8080 at L3/L4
```

Use Hubble to watch this live:

```bash
kubectl -n kube-system port-forward svc/hubble-ui 12000:80
# open http://localhost:12000, select the cilium-shop namespace,
# and watch allowed (green) vs dropped (red) flows in real time
```

## 6. Layer on mutual authentication (mTLS)

This is a separate, optional stage - only do this once you're comfortable
with network policies and want to add identity-based authentication on
top. It installs SPIRE and enables Cilium's Mutual Authentication feature
via a second script, so the base install in step 2 stays untouched until
you're ready:

```bash
cd infra
./install-mtls.sh
cd ..
```

This upgrades the existing Cilium Helm release in place (`--reuse-values`,
so your step 2 settings are kept) and adds:
- A SPIRE server + agent, auto-deployed by Cilium's Helm chart
  (`authentication.mutual.spire.enabled=true`)
- A SPIFFE identity for every pod, derived automatically from its
  Kubernetes ServiceAccount - no certificates to generate or mount
  yourself

Confirm SPIRE is healthy:

```bash
kubectl -n cilium-spire get pods
```

Now apply the mTLS policy. `k8s/mtls/cnp-payments-require-mtls.yaml` has
the **same `metadata.name: payments-ingress`** as the plain policy from
step 5, so applying it replaces that policy in place rather than creating
a duplicate:

```bash
kubectl apply -f k8s/mtls/cnp-payments-require-mtls.yaml
```

The storefront should still work - orders and payments both have SPIFFE
identities derived from their ServiceAccounts, so the mutual auth
handshake succeeds transparently.

To prove enforcement, temporarily scale up the rogue pod's privileges is
unnecessary - it was already blocked at L3/L4. The more interesting proof
is with Hubble: run `hubble observe --namespace cilium-shop -f` while
placing an order and look for the `auth-type` / `spiffe` fields on the
orders -> payments flow. You can also temporarily remove the SPIRE
identity trust by scaling `spire-server` to 0 replicas in the
`cilium-spire` namespace and watch orders -> payments start failing the
handshake (401/auth-required in Hubble) even though the L3/L4/L7 rule
still matches - then scale it back up.

## 7. Clean up

```bash
kubectl delete -k k8s/base
eksctl delete cluster -f infra/eksctl-cluster.yaml
```

`eksctl delete cluster` also tears down the managed VPC, NAT gateway, node
group, and cluster security group (including the NodePort ingress rule
added in step 4) it created in step 1. Since `frontend` is a `NodePort`
rather than a `LoadBalancer`, there's no separate ELB to worry about
cleaning up first.
