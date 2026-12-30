/// <reference types="@webgpu/types" />

import { DOT_SHADER, DRAW_SHADER, MIPMAP_SHADER, QUAD_FLOATS } from "./shaders";

/** One picture in a texture: `layer` of an array that others can share. */
export type TextureSlot = {
  texture: GPUTexture;
  group: GPUBindGroup;
  layer: number;
};

/** Quads that follow each other and use the same texture. */
export type Run = { group: GPUBindGroup; first: number; count: number };

export type ViewUniform = {
  matrix: readonly number[];
  width: number;
  height: number;
  px: number;
  zoom: number;
  frameRadius: number;
  frameStroke: number;
  /** ms, on the clock of the fades */
  time: number;
  fadeTime: number;
};

export const getMipCount = (
  width: number,
  height: number,
  /** the longest side of the last one */
  smallest = 1,
) => Math.max(1, Math.floor(Math.log2(Math.max(width, height) / smallest)) + 1);

export const getTextureBytes = (
  width: number,
  height: number,
  layers: number,
  hasMips: boolean,
) => Math.round(width * height * 4 * layers * (hasMips ? 4 / 3 : 1));

/**
 * All that talks to the graphics chip, and nothing that knows of elements or of
 * the DOM: it could run in a worker as it is.
 */
export class GpuCore {
  bytes = 0;
  drawCalls = 0;
  readonly blank: TextureSlot;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly drawPipeline: GPURenderPipeline;
  private readonly mipPipeline: GPUComputePipeline;
  private readonly viewBuffer: GPUBuffer;
  private readonly viewGroup: GPUBindGroup;
  private readonly smooth: GPUSampler;
  private readonly dotPipeline: GPURenderPipeline;
  private readonly dotBuffer: GPUBuffer;
  private readonly dotGroup: GPUBindGroup;
  private quadBuffer: GPUBuffer | null = null;
  private bundle: GPURenderBundle | null = null;
  /** textures whose smaller sizes are not made yet */
  private outdatedMips: TextureSlot[] = [];
  private isDestroyed = false;
  /** frames that the graphics chip has not finished */
  framesInWork = 0;
  /** what the last frames sent to it, for the report */
  sent = { textures: 0, textureMB: 0, uploads: 0, uploadMB: 0, mipmaps: 0 };

  private count(uploads: number, bytes: number) {
    this.sent.uploads += uploads;
    this.sent.uploadMB += bytes / 1e6;
  }

  takeSent() {
    const { sent } = this;
    this.sent = {
      textures: 0,
      textureMB: 0,
      uploads: 0,
      uploadMB: 0,
      mipmaps: 0,
    };
    return sent;
  }

  constructor(
    readonly device: GPUDevice,
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    gpu: GPU,
  ) {
    this.context = canvas.getContext("webgpu") as unknown as GPUCanvasContext;
    this.format = gpu.getPreferredCanvasFormat();
    this.context.configure({
      device,
      format: this.format,
      alphaMode: "premultiplied",
    });
    const module = device.createShaderModule({ code: DRAW_SHADER });
    const attributes: GPUVertexAttribute[] = [];
    for (let index = 0; index < QUAD_FLOATS / 4; index++) {
      attributes.push({
        shaderLocation: index,
        offset: index * 16,
        format: "float32x4",
      });
    }
    this.drawPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module,
        buffers: [
          { arrayStride: QUAD_FLOATS * 4, stepMode: "instance", attributes },
        ],
      },
      primitive: { topology: "triangle-strip" },
      fragment: {
        module,
        targets: [
          {
            format: this.format,
            blend: {
              color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
            },
          },
        ],
      },
    });
    const dotModule = device.createShaderModule({ code: DOT_SHADER });
    this.dotPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: dotModule },
      fragment: { module: dotModule, targets: [{ format: this.format }] },
    });
    this.dotBuffer = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.dotGroup = device.createBindGroup({
      layout: this.dotPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.dotBuffer } }],
    });
    this.mipPipeline = device.createComputePipeline({
      layout: "auto",
      compute: { module: device.createShaderModule({ code: MIPMAP_SHADER }) },
    });
    this.viewBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.viewGroup = device.createBindGroup({
      layout: this.drawPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.viewBuffer } }],
    });
    this.smooth = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
      // the smallest sizes of photos are stretched to a square
      maxAnisotropy: 4,
    });
    [this.blank] = this.createTexture(1, 1, 1, false);
  }

  /** One texture with `layers` pictures of the same size. */
  createTexture(
    width: number,
    height: number,
    layers: number,
    hasMips: boolean,
    /** the longest side of the smallest mipmap */
    smallestMip = 1,
  ): TextureSlot[] {
    const texture = this.device.createTexture({
      size: [width, height, layers],
      format: "rgba8unorm",
      mipLevelCount: hasMips ? getMipCount(width, height, smallestMip) : 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        // `copyExternalImageToTexture` needs it
        GPUTextureUsage.RENDER_ATTACHMENT |
        (hasMips ? GPUTextureUsage.STORAGE_BINDING : 0),
    });
    this.bytes += getTextureBytes(width, height, layers, hasMips);
    this.sent.textures++;
    this.sent.textureMB +=
      getTextureBytes(width, height, layers, hasMips) / 1e6;
    const group = this.device.createBindGroup({
      layout: this.drawPipeline.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: texture.createView({ dimension: "2d-array" }) },
        { binding: 1, resource: this.smooth },
      ],
    });
    return Array.from({ length: layers }, (_, layer) => ({
      texture,
      group,
      layer,
    }));
  }

  destroyTexture({ texture }: TextureSlot) {
    const { width, height, depthOrArrayLayers, mipLevelCount } = texture;
    this.bytes -= getTextureBytes(
      width,
      height,
      depthOrArrayLayers,
      mipLevelCount > 1,
    );
    this.outdatedMips = this.outdatedMips.filter(
      (slot) => slot.texture !== texture,
    );
    texture.destroy();
  }

  upload(
    slot: TextureSlot,
    source: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
    size: { width: number; height: number },
    at = { x: 0, y: 0 },
  ) {
    this.device.queue.copyExternalImageToTexture(
      { source },
      {
        texture: slot.texture,
        origin: [at.x, at.y, slot.layer],
        premultipliedAlpha: true,
      },
      [size.width, size.height],
    );
    this.count(1, size.width * size.height * 4);
    this.makeMips(slot);
  }

  /** Some rows of a picture. Call `makeMips` after the last of them. */
  uploadRows(
    slot: TextureSlot,
    source: ImageBitmap,
    first: number,
    count: number,
  ) {
    this.device.queue.copyExternalImageToTexture(
      { source, origin: [0, first] },
      {
        texture: slot.texture,
        origin: [0, first, slot.layer],
        premultipliedAlpha: true,
      },
      [source.width, count],
    );
    this.count(1, source.width * count * 4);
  }

  makeMips(slot: TextureSlot) {
    if (slot.texture.mipLevelCount > 1) {
      this.outdatedMips.push(slot);
    }
  }

  /** Copies parts of one texture to others, all in one step. */
  copyParts(
    source: TextureSlot,
    parts: readonly {
      from: { x: number; y: number };
      to: { x: number; y: number };
      slot: TextureSlot;
      width: number;
      height: number;
    }[],
  ) {
    const encoder = this.device.createCommandEncoder();
    for (const { from, to, slot, width, height } of parts) {
      encoder.copyTextureToTexture(
        { texture: source.texture, origin: [from.x, from.y] },
        { texture: slot.texture, origin: [to.x, to.y, slot.layer] },
        [width, height],
      );
    }
    this.device.queue.submit([encoder.finish()]);
  }

  /** Call it when the quads or their textures changed. A pan or a zoom does
   * not. */
  setQuads(quads: Float32Array<ArrayBuffer>, runs: readonly Run[]) {
    const { device } = this;
    if (!this.quadBuffer || this.quadBuffer.size < quads.byteLength) {
      this.quadBuffer?.destroy();
      this.quadBuffer = device.createBuffer({
        size: Math.max(quads.byteLength * 2, 4096),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    if (quads.byteLength) {
      device.queue.writeBuffer(this.quadBuffer, 0, quads);
    }
    const encoder = device.createRenderBundleEncoder({
      colorFormats: [this.format],
    });
    encoder.setPipeline(this.drawPipeline);
    encoder.setBindGroup(0, this.viewGroup);
    encoder.setVertexBuffer(0, this.quadBuffer);
    for (const { group, first, count } of runs) {
      encoder.setBindGroup(1, group);
      encoder.draw(4, count, 0, first);
    }
    this.bundle = encoder.finish();
    this.drawCalls = runs.length;
  }

  /** `dots`: see `Dots` in the shader */
  draw(view: ViewUniform, dots: readonly number[] | null) {
    const { device } = this;
    const { matrix, width, height, px, zoom, frameRadius, frameStroke } = view;
    device.queue.writeBuffer(
      this.viewBuffer,
      0,
      new Float32Array([
        ...matrix,
        width,
        height,
        px,
        zoom,
        frameRadius,
        frameStroke,
        view.time,
        view.fadeTime,
        0,
        0,
      ]),
    );
    const encoder = device.createCommandEncoder();
    this.encodeMips(encoder);
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    if (dots) {
      device.queue.writeBuffer(this.dotBuffer, 0, new Float32Array(dots));
      pass.setPipeline(this.dotPipeline);
      pass.setBindGroup(0, this.dotGroup);
      pass.draw(3);
    }
    if (this.bundle) {
      pass.executeBundles([this.bundle]);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    this.framesInWork++;
    const finish = () => {
      this.framesInWork--;
    };
    device.queue.onSubmittedWorkDone().then(finish, finish);
  }

  private encodeMips(encoder: GPUCommandEncoder) {
    if (!this.outdatedMips.length) {
      return;
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.mipPipeline);
    for (const slot of this.outdatedMips) {
      const { texture } = slot;
      this.sent.mipmaps++;
      this.getMipGroups(slot).forEach((group, index) => {
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(
          Math.ceil(Math.max(1, texture.width >> (index + 1)) / 8),
          Math.ceil(Math.max(1, texture.height >> (index + 1)) / 8),
        );
      });
    }
    pass.end();
    this.outdatedMips = [];
  }

  /** for each layer of a texture. A layer gets many pictures in its life. */
  private readonly mipGroups = new WeakMap<GPUTexture, GPUBindGroup[][]>();

  private getMipGroups({ texture, layer }: TextureSlot) {
    let layers = this.mipGroups.get(texture);
    if (!layers) {
      layers = [];
      this.mipGroups.set(texture, layers);
    }
    if (!layers[layer]) {
      const groups: GPUBindGroup[] = [];
      layers[layer] = groups;
      const getView = (level: number) =>
        texture.createView({
          dimension: "2d",
          baseMipLevel: level,
          mipLevelCount: 1,
          baseArrayLayer: layer,
          arrayLayerCount: 1,
        });
      for (let level = 1; level < texture.mipLevelCount; level++) {
        groups.push(
          this.device.createBindGroup({
            layout: this.mipPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: getView(level - 1) },
              { binding: 1, resource: getView(level) },
              { binding: 2, resource: this.smooth },
            ],
          }),
        );
      }
    }
    return layers[layer];
  }

  destroy() {
    if (!this.isDestroyed) {
      this.isDestroyed = true;
      this.bundle = null;
      this.context.unconfigure();
      // frees all of its textures and buffers. The canvas stays, for the next
      // device.
      this.device.destroy();
    }
  }
}
