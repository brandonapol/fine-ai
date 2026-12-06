# Deploying fine-ai to DigitalOcean

A single Droplet running Docker, a block volume mounted at `/mnt/fine_data` for the SQLite
database, Caddy for automatic TLS, and optional Litestream backups to Spaces.

These commands create billable resources: a `s-1vcpu-1gb` Droplet and a 5 GiB volume cost
roughly 7 USD a month at the time of writing. Nothing here runs automatically.

The app image is standalone. If you already have a reverse proxy, skip Caddy and use the
`docker run` command at the end.

## 0. Prerequisites

- [`doctl`](https://docs.digitalocean.com/reference/doctl/how-to/install/) authenticated with
  `doctl auth init`
- An SSH key uploaded to DigitalOcean
- A domain managed by DigitalOcean DNS, or the ability to add an A record elsewhere
- The GHCR package set to public, or `docker login ghcr.io` on the Droplet

Set some variables for the rest of this guide:

```sh
export REGION=nyc3
export DOMAIN=example.com
export SUBDOMAIN=fine
export SSH_KEY_ID=$(doctl compute ssh-key list --format ID --no-header | head -n 1)
```

## 1. Create the Droplet

```sh
doctl compute droplet create fine-ai \
  --region "$REGION" \
  --size s-1vcpu-1gb \
  --image ubuntu-24-04-x64 \
  --ssh-keys "$SSH_KEY_ID" \
  --tag-name fine-ai \
  --enable-monitoring \
  --wait

export DROPLET_ID=$(doctl compute droplet list fine-ai --format ID --no-header)
export DROPLET_IP=$(doctl compute droplet list fine-ai --format PublicIPv4 --no-header)
echo "$DROPLET_ID $DROPLET_IP"
```

## 2. Create and attach the volume

```sh
doctl compute volume create fine-data \
  --region "$REGION" \
  --size 5GiB \
  --fs-type ext4

export VOLUME_ID=$(doctl compute volume list --format ID,Name --no-header | awk '$2=="fine-data"{print $1}')
doctl compute volume-action attach "$VOLUME_ID" "$DROPLET_ID" --wait
```

## 3. Firewall

Allow SSH, HTTP (for the ACME challenge and redirect), and HTTPS. Everything else inbound is
dropped.

```sh
doctl compute firewall create \
  --name fine-ai \
  --tag-names fine-ai \
  --inbound-rules "protocol:tcp,ports:22,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:80,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:443,address:0.0.0.0/0,address:::/0 protocol:udp,ports:443,address:0.0.0.0/0,address:::/0" \
  --outbound-rules "protocol:tcp,ports:all,address:0.0.0.0/0,address:::/0 protocol:udp,ports:all,address:0.0.0.0/0,address:::/0 protocol:icmp,address:0.0.0.0/0,address:::/0"
```

Consider restricting port 22 to your own address.

## 4. DNS

```sh
doctl compute domain records create "$DOMAIN" \
  --record-type A \
  --record-name "$SUBDOMAIN" \
  --record-data "$DROPLET_IP" \
  --record-ttl 300
```

If your DNS lives elsewhere, add the same A record there. Wait until
`dig +short "$SUBDOMAIN.$DOMAIN"` returns the Droplet IP before starting Caddy, or the
certificate request will fail and be retried.

## 5. Prepare the Droplet

```sh
ssh root@"$DROPLET_IP"
```

On the Droplet:

```sh
curl -fsSL https://get.docker.com | sh

mkdir -p /mnt/fine_data
mountpoint -q /mnt/fine_data || mount -o defaults,nofail,discard,noatime \
  /dev/disk/by-id/scsi-0DO_Volume_fine-data /mnt/fine_data
grep -q fine-data /etc/fstab || echo \
  '/dev/disk/by-id/scsi-0DO_Volume_fine-data /mnt/fine_data ext4 defaults,nofail,discard,noatime 0 2' \
  >> /etc/fstab

chown 1000:1000 /mnt/fine_data
```

The `chown` matters: the container runs as uid 1000 and cannot write to a root-owned volume.

## 6. Copy the deploy files and configure

From your machine, in the repository root:

```sh
ssh root@"$DROPLET_IP" mkdir -p /opt/fine-ai
scp deploy/docker-compose.yml deploy/Caddyfile deploy/litestream.yml deploy/.env.example \
  root@"$DROPLET_IP":/opt/fine-ai/
```

On the Droplet:

```sh
cd /opt/fine-ai
cp .env.example .env
chmod 600 .env
nano .env
```

Set at least `FINE_DOMAIN` (for example `fine.example.com`) and `ADMIN_PASSWORD`.

## 7. Run

```sh
cd /opt/fine-ai
docker compose pull
docker compose up -d
docker compose ps
curl -fsS https://$(grep ^FINE_DOMAIN .env | cut -d= -f2)/healthz
```

Open `https://fine.example.com`, sign in, and create a project and an API key under
Settings. To load demo data instead:

```sh
docker compose exec app node dist/scripts/seed.js
```

## Updating

```sh
cd /opt/fine-ai
docker compose pull && docker compose up -d
```

Migrations run automatically on startup.

## Optional: Litestream backups to Spaces

Litestream runs as a sidecar that shares the data volume and streams the SQLite WAL to a
Spaces bucket. It is behind a compose profile, so it only starts when you ask for it.

1. Create a Spaces bucket and an access key in the DigitalOcean control panel (Spaces is
   billed separately).
2. In `/opt/fine-ai/.env` set:

   ```sh
   COMPOSE_PROFILES=backup
   LITESTREAM_ACCESS_KEY_ID=...
   LITESTREAM_SECRET_ACCESS_KEY=...
   LITESTREAM_BUCKET=my-fine-backups
   LITESTREAM_ENDPOINT=https://nyc3.digitaloceanspaces.com
   LITESTREAM_PATH=fine-ai
   ```

3. `docker compose up -d` and check `docker compose logs litestream`.

To restore onto a fresh volume, stop the app and run:

```sh
docker compose stop app
docker compose run --rm litestream restore -config /etc/litestream.yml -if-db-not-exists /data/fine.db
docker compose up -d
```

## Without Caddy

The image needs nothing else. Behind your own TLS-terminating proxy:

```sh
docker run -d --name fine-ai --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v /mnt/fine_data:/data \
  -e ADMIN_PASSWORD='pick-a-long-password' \
  -e PUBLIC_URL=https://fine.example.com \
  -e TRUST_PROXY=true \
  ghcr.io/brandonapol/fine-ai:latest
```

## Teardown

```sh
doctl compute droplet delete fine-ai
doctl compute volume delete "$VOLUME_ID"
doctl compute firewall list --format ID,Name --no-header | awk '$2=="fine-ai"{print $1}' \
  | xargs doctl compute firewall delete
```

Deleting the volume deletes the database.
