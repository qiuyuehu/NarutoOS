package fixture
{
    import flash.events.Event;

    public final class NativeEvent extends Event
    {
        public var box:Object;
        public var command:Object;

        public function NativeEvent(type:String, box:Object, command:Object)
        {
            super(type);
            this.box = box;
            this.command = command;
        }
    }
}
