from e2b import Template, default_build_logger

NODE_VERSION = "22.24.0"
b = (
    Template()
    .from_base_image()
    .run_cmd(
        f"curl -fsSL https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-linux-x64.tar.gz -o /tmp/node.tar.gz "
        f"&& tar -xzf /tmp/node.tar.gz -C $HOME --strip-components=1 "
        f"&& rm /tmp/node.tar.gz && mkdir -p $HOME/.local/bin "
        f"&& ln -sf $HOME/bin/node $HOME/.local/bin/node "
        f"&& ln -sf $HOME/bin/npm $HOME/.local/bin/npm "
        f"&& ln -sf $HOME/bin/npx $HOME/.local/bin/npx "
        f"&& $HOME/bin/node -v && PATH=$HOME/.local/bin:$PATH npm -v"
    )
    .run_cmd("git --version && gpg --version | head -1 && which curl tar gzip xz unzip make g++ python3")
)
info = Template.build(
    b,
    "owlshift-node22",
    cpu_count=2,
    memory_mb=4096,
    on_build_logs=default_build_logger(),
)
print("BUILD DONE:", info.template_id if hasattr(info, 'template_id') else info)
