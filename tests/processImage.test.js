const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { GetObjectCommand } = require('@aws-sdk/client-s3');
const { DetectFacesCommand, DetectModerationLabelsCommand } = require('@aws-sdk/client-rekognition');
const sharp = require('sharp');
const { createImageProcessor } = require('../src/processImage');

async function fixture(rekognitionResponse) {
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#123456' } }).jpeg().toBuffer();
    const s3 = { send: mock.fn(async () => ({ Body: { transformToByteArray: async () => new Uint8Array(image) } })) };
    const rekognition = { send: mock.fn(async () => rekognitionResponse) };
    return { image, s3, rekognition, processImage: createImageProcessor({ s3, rekognition }) };
}

function event(feature) {
    return { body: JSON.stringify({ imageKey: 'test-key', feature }) };
}

test('uses SDK v3 streaming bodies and face results to crop the actual image', async () => {
    const context = await fixture({ FaceDetails: [{ BoundingBox: { Left: 0.1, Top: 0.2, Width: 0.5, Height: 0.4 } }] });
    const response = await context.processImage(event('smartCropping'));
    assert.equal(response.statusCode, 200);
    assert.equal(response.isBase64Encoded, true);
    assert.equal(response.headers['Content-Type'], 'image/jpeg');
    assert.ok(context.s3.send.mock.calls[0].arguments[0] instanceof GetObjectCommand);
    assert.equal(context.s3.send.mock.calls[0].arguments[0].input.Key, 'test-key');
    assert.ok(context.rekognition.send.mock.calls[0].arguments[0] instanceof DetectFacesCommand);
    const metadata = await sharp(Buffer.from(response.body, 'base64')).metadata();
    assert.equal(metadata.width, 50);
    assert.equal(metadata.height, 40);
});

test('preserves unflagged images without transcoding', async () => {
    const context = await fixture({ ModerationLabels: [] });
    const response = await context.processImage(event('contentModeration'));
    assert.equal(response.body, context.image.toString('base64'));
    const command = context.rekognition.send.mock.calls[0].arguments[0];
    assert.ok(command instanceof DetectModerationLabelsCommand);
    assert.equal(command.input.MinConfidence, 80);
    assert.deepEqual(command.input.Image.Bytes, context.image);
});

test('blurs flagged images and returns a valid image', async () => {
    const context = await fixture({ ModerationLabels: [{ Name: 'Violence' }] });
    const response = await context.processImage(event('contentModeration'));
    const output = Buffer.from(response.body, 'base64');
    assert.equal(response.statusCode, 200);
    const expected = await sharp(context.image).blur(10).toBuffer();
    assert.deepEqual(output, expected);
});

test('returns 400 for unsupported features', async () => {
    const context = await fixture({});
    const response = await context.processImage(event('invalidFeature'));
    assert.equal(response.statusCode, 400);
    assert.equal(context.rekognition.send.mock.callCount(), 0);
});

test('propagates S3 failures without contacting Rekognition', async () => {
    const rekognition = { send: mock.fn() };
    const processImage = createImageProcessor({ s3: { send: async () => { throw new Error('S3 unavailable'); } }, rekognition });
    await assert.rejects(processImage(event('smartCropping')), /S3 unavailable/);
    assert.equal(rekognition.send.mock.callCount(), 0);
});
