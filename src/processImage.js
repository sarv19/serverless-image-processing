const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const {
    RekognitionClient,
    DetectFacesCommand,
    DetectModerationLabelsCommand,
} = require('@aws-sdk/client-rekognition');
const sharp = require('sharp');
const calculateCropParameters = require('./calculateCropParameters');
const createResponse = require('./createResponse');

function createImageProcessor({ s3 = new S3Client({}), rekognition = new RekognitionClient({}) } = {}) {
    return async function processImage(event) {
        const { imageKey, feature } = JSON.parse(event.body);
        const originalImage = await s3.send(new GetObjectCommand({
            Bucket: 'your-source-bucket',
            Key: imageKey,
        }));
        const imageBuffer = Buffer.from(await originalImage.Body.transformToByteArray());

        switch (feature) {
            case 'smartCropping': {
                const faces = await rekognition.send(new DetectFacesCommand({
                    Image: { Bytes: imageBuffer },
                    Attributes: ['ALL'],
                }));
                const cropParams = calculateCropParameters(faces);
                const croppedImageBuffer = await sharp(imageBuffer).extract(cropParams).toBuffer();
                return createResponse(croppedImageBuffer);
            }
            case 'contentModeration': {
                const labels = await rekognition.send(new DetectModerationLabelsCommand({
                    Image: { Bytes: imageBuffer },
                    MinConfidence: 80,
                }));
                const result = labels.ModerationLabels.length > 0
                    ? await sharp(imageBuffer).blur(10).toBuffer()
                    : imageBuffer;
                return createResponse(result);
            }
            default:
                return { statusCode: 400, body: JSON.stringify('Invalid feature specified') };
        }
    };
}

module.exports = createImageProcessor();
module.exports.createImageProcessor = createImageProcessor;
